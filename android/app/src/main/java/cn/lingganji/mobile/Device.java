package cn.lingganji.mobile;

import okhttp3.*;

import okio.BufferedSource;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.*;
import java.net.*;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.SSLException;

/** Methods called only by the bundled Python runtime. Not a WebView interface. */
public final class Device {
    final KeyVault vault;
    final MediaStoreLocal media;
    private final OkHttpClient pages, models, localModels;
    private static final int PAGE_LIMIT_MIB = 20;
    private static final long PAGE_LIMIT_BYTES = PAGE_LIMIT_MIB * 1024L * 1024L;
    private static final Pattern CHARSET =
            Pattern.compile("(?i)charset\\s*=\\s*['\"]?([a-z0-9._-]+)");

    Device(KeyVault vault, MediaStoreLocal media) {
        this.vault = vault;
        this.media = media;
        pages =
                new OkHttpClient.Builder()
                        .followRedirects(false)
                        .followSslRedirects(false)
                        .retryOnConnectionFailure(false)
                        .proxy(Proxy.NO_PROXY)
                        .connectTimeout(9, TimeUnit.SECONDS)
                        .readTimeout(14, TimeUnit.SECONDS)
                        .callTimeout(22, TimeUnit.SECONDS)
                        .dns(
                                host -> {
                                    List<InetAddress> safe = new ArrayList<>();
                                    for (InetAddress address : Dns.SYSTEM.lookup(host))
                                        if (isPublic(address)) safe.add(address);
                                    if (safe.isEmpty()) throw new UnknownHostException("非公开地址");
                                    return safe;
                                })
                        .addNetworkInterceptor(
                                chain -> {
                                    if (chain.connection() == null
                                            || !isPublic(
                                                    chain.connection()
                                                            .route()
                                                            .socketAddress()
                                                            .getAddress()))
                                        throw new IOException("非公开地址");
                                    return chain.proceed(chain.request());
                                })
                        .build();
        models =
                new OkHttpClient.Builder()
                        .followRedirects(false)
                        .followSslRedirects(false)
                        .retryOnConnectionFailure(false)
                        .connectTimeout(15, TimeUnit.SECONDS)
                        .readTimeout(110, TimeUnit.SECONDS)
                        .callTimeout(135, TimeUnit.SECONDS)
                        .build();
        // Device-only providers must not route through a configured system proxy.
        localModels =
                models.newBuilder()
                        .proxy(Proxy.NO_PROXY)
                        .dns(
                                host -> {
                                    if (!"localhost".equals(host) && !"127.0.0.1".equals(host))
                                        throw new UnknownHostException("仅支持本机地址");
                                    return Collections.singletonList(
                                            InetAddress.getByName("127.0.0.1"));
                                })
                        .build();
    }

    static boolean isPublic(InetAddress address) {
        if (address == null
                || address.isAnyLocalAddress()
                || address.isLoopbackAddress()
                || address.isLinkLocalAddress()
                || address.isSiteLocalAddress()
                || address.isMulticastAddress()) return false;
        byte[] b = address.getAddress();
        if (b.length == 16)
            return (b[0] & 0xfe) != 0xfc
                    && !(address instanceof Inet6Address v6 && v6.isIPv4CompatibleAddress());
        int first = b[0] & 255, second = b[1] & 255;
        return first != 0
                && first < 224
                && !(first == 100 && second >= 64 && second < 128)
                && !(first == 198 && (second == 18 || second == 19));
    }

    public boolean isOffline() {
        return vault.isOffline();
    }

    public boolean isConfigured() {
        return vault.isConfigured();
    }

    public boolean isLocalModel() {
        return vault.isLocalModel();
    }

    public long modelRevision() {
        return vault.revision();
    }

    public boolean autoAi() {
        return vault.autoAi();
    }

    public int offsetMinutes() {
        return TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60000;
    }

    void stopNetwork() {
        pages.dispatcher().cancelAll();
        models.dispatcher().cancelAll();
    }

    private static String error(String text) {
        try {
            return new JSONObject().put("error", text).toString();
        } catch (Exception ignored) {
            return "{\"error\":\"请求失败\"}";
        }
    }

    static HttpUrl publicUrl(HttpUrl url) throws IOException {
        if (url == null || !url.username().isEmpty() || !url.password().isEmpty())
            throw new IOException();
        if (!url.isHttps())
            url =
                    url.newBuilder()
                            .scheme("https")
                            .port(url.port() == 80 ? 443 : url.port())
                            .build();
        String host = url.host();
        if (host.matches("[0-9.]+") || host.contains(":")) {
            if (!isPublic(InetAddress.getByName(host))) throw new IOException();
        } else if (!host.contains(".") || host.endsWith(".local") || host.endsWith(".localhost"))
            throw new IOException();
        return url;
    }

    private Response get(String input, boolean image, String referer) throws IOException {
        HttpUrl url = publicUrl(HttpUrl.parse(input));
        for (int count = 0; count <= 5; count++) {
            if (isOffline()) throw new IOException();
            Request.Builder builder =
                    new Request.Builder()
                            .url(url)
                            .header(
                                    "User-Agent",
                                    "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML,"
                                            + " like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")
                            .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.6")
                            .header(
                                    "Accept",
                                    image
                                            ? "image/*"
                                            : "text/html,application/xhtml+xml,text/plain;q=0.9");
            if (image) {
                HttpUrl ref = HttpUrl.parse(referer);
                if (ref != null)
                    builder.header(
                            "Referer",
                            ref.newBuilder()
                                    .encodedPath("/")
                                    .query(null)
                                    .fragment(null)
                                    .build()
                                    .toString());
            }
            Response response = pages.newCall(builder.build()).execute();
            if (!response.isRedirect()) return response;
            try {
                String loc = response.header("Location");
                if (loc == null) throw new IOException();
                url = publicUrl(url.resolve(loc));
            } finally {
                response.close();
            }
        }
        throw new IOException("跳转次数过多");
    }

    // Pass the decoded response bytes to Python directly. Building a full Java
    // String as well can exhaust the managed heap on multi-MiB pages.
    public Map<String, Object> page(String input) {
        if (isOffline()) return Collections.singletonMap("error", "已开启离线模式");
        try (Response r = get(input, false, "")) {
            return readPage(r);
        } catch (InterruptedIOException ex) {
            return Collections.singletonMap("error", "读取超时，链接已保留，可重试或补充正文");
        } catch (Exception ex) {
            return Collections.singletonMap("error", "无法读取公开网页，请检查网络、重试或补充正文");
        }
    }

    static Map<String, Object> readPage(Response r) throws IOException {
        ResponseBody body = r.body();
        if (r.code() == 401 || r.code() == 403)
            return Collections.singletonMap("error", "网站可能需要登录或验证（HTTP " + r.code() + "）");
        if (!r.isSuccessful() || body == null)
            return Collections.singletonMap("error", "自动读取失败（HTTP " + r.code() + "），已保留链接");
        MediaType type = body.contentType();
        if (type != null && !type.type().equals("text") && !type.subtype().contains("html"))
            return Collections.singletonMap("error", "这个链接不是网页，可改为粘贴正文");

        // OkHttp transparently decodes gzip. Probe one extra byte on that stream,
        // even when Content-Length is absent, and never parse an incomplete prefix.
        BufferedSource source = body.source();
        if (body.contentLength() > PAGE_LIMIT_BYTES || source.request(PAGE_LIMIT_BYTES + 1))
            return Collections.singletonMap(
                    "error", "网页解压后超过 " + PAGE_LIMIT_MIB + " MiB，链接已保留，可补充正文或截图");

        // request returned false at EOF. Sniff at most 4 KiB, then consume only
        // the bounded buffer. The parser does the character decoding once.
        Charset cs = type == null ? null : type.charset();
        if (cs == null) {
            long head = Math.min(source.getBuffer().size(), 4096);
            Matcher m =
                    CHARSET.matcher(source.peek().readString(head, StandardCharsets.ISO_8859_1));
            if (m.find())
                try {
                    cs = Charset.forName(m.group(1));
                } catch (IllegalArgumentException ignored) {
                }
        }
        Map<String, Object> result = new HashMap<>();
        result.put("url", r.request().url().toString());
        result.put("charset", (cs != null ? cs : StandardCharsets.UTF_8).name());
        result.put("html", source.getBuffer().readByteArray());
        return result;
    }

    public String image(String link, String referer) {
        if (isOffline()) return "";
        try (Response r = get(link, true, referer)) {
            if (!r.isSuccessful() || r.body() == null) return "";
            return media.store(MediaStoreLocal.read(r.body().byteStream(), 7 * 1024 * 1024));
        } catch (Exception ex) {
            return "";
        }
    }

    public String chat(String body, String pictures, long expected) {
        if (isOffline()) return error("离线模式下无法请求模型");
        try {
            return complete(vault.read(expected), new JSONObject(body), new JSONArray(pictures));
        } catch (Exception ex) {
            return error("无法读取模型配置，请更新密钥后重试");
        }
    }

    String test(JSONObject form) throws Exception {
        KeyVault.Model model = vault.checked(form);
        JSONObject body =
                new JSONObject()
                        .put(
                                "messages",
                                new JSONArray()
                                        .put(
                                                new JSONObject()
                                                        .put("role", "user")
                                                        .put("content", "只回复 OK")))
                        .put("max_tokens", 64);
        return complete(model, body, new JSONArray());
    }

    private String complete(KeyVault.Model model, JSONObject body, JSONArray images) {
        if (isOffline()) return error("离线模式下无法请求模型");
        if (model.base.isEmpty() || model.name.isEmpty()) return error("还没有配置模型");
        try {
            body.put("model", model.name).put("stream", false);
            if (images.length() > 0) {
                JSONArray messages = body.getJSONArray("messages");
                JSONObject last = messages.getJSONObject(messages.length() - 1);
                JSONArray parts =
                        new JSONArray()
                                .put(
                                        new JSONObject()
                                                .put("type", "text")
                                                .put("text", last.getString("content")));
                for (int i = 0; i < Math.min(images.length(), 4); i++) {
                    parts.put(
                            new JSONObject()
                                    .put("type", "image_url")
                                    .put(
                                            "image_url",
                                            new JSONObject()
                                                    .put(
                                                            "url",
                                                            media.asData(images.getString(i)))));
                }
                last.put("content", parts);
            }
            Request.Builder b =
                    new Request.Builder()
                            .url(model.endpoint())
                            .header("Accept", "application/json");
            if (!model.key.isEmpty()) b.header("Authorization", "Bearer " + model.key);
            Request request =
                    b.post(
                                    RequestBody.create(
                                            body.toString(),
                                            MediaType.get("application/json; charset=utf-8")))
                            .build();
            if (isOffline()) return error("已暂停联网");
            OkHttpClient client = KeyVault.Model.local(model.base) ? localModels : models;
            try (Response r = client.newCall(request).execute()) {
                if (!r.isSuccessful() || r.body() == null) {
                    return switch (r.code()) {
                        case 401, 403 -> error("密钥或接口权限不正确");
                        case 404 -> error("接口路径或模型不存在，请核对地址和模型名");
                        case 429 -> error("调用过于频繁或配额不足，请稍后重试");
                        case 400, 422 ->
                                error(images.length() > 0 ? "请求被拒绝，请确认模型支持图片" : "请检查模型名称和接口兼容性");
                        default -> error("模型服务返回 HTTP " + r.code() + "，请检查接口地址");
                    };
                }
                String raw =
                        new String(
                                MediaStoreLocal.read(r.body().byteStream(), 2 * 1024 * 1024),
                                StandardCharsets.UTF_8);
                JSONObject choice = new JSONObject(raw).getJSONArray("choices").getJSONObject(0);
                Object content = choice.getJSONObject("message").opt("content");
                if (!(content instanceof String answer) || answer.trim().isEmpty())
                    return error("接口没有返回文本，请检查模型和响应格式");
                return new JSONObject().put("text", answer).toString();
            }
        } catch (SSLException e) {
            return error("无法验证模型服务的 HTTPS 证书");
        } catch (InterruptedIOException e) {
            return error("模型响应超时，请稍后再试");
        } catch (IOException e) {
            return error("连接模型失败，请检查网络与接口地址");
        } catch (Exception e) {
            return error("未收到兼容 Chat Completions 的响应");
        }
    }
}
