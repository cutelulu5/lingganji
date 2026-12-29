package cn.lingganji.mobile;

import static org.junit.Assert.*;

import android.content.Context;
import android.graphics.Bitmap;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import com.chaquo.python.PyObject;
import com.chaquo.python.Python;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;

import okio.Buffer;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.net.InetAddress;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.zip.GZIPOutputStream;

/**
 * Instrumentation fixtures run on a dedicated emulator. The test-only HTTP fixture binds to
 * loopback, never to the LAN, and is absent from the APK. Its temporary library and settings are
 * isolated from the user's library.
 */
@RunWith(AndroidJUnit4.class)
public class LocalEngineTest {
    LingganjiApp app;
    File root;
    Device device;
    String prefs;
    PyObject engine;

    @Before
    public void createLibrary() throws Exception {
        app =
                (LingganjiApp)
                        InstrumentationRegistry.getInstrumentation()
                                .getTargetContext()
                                .getApplicationContext();
        prefs = "ui-check-" + UUID.randomUUID();
        root = new File(app.getCacheDir(), prefs);
        device = new Device(new KeyVault(app, prefs), new MediaStoreLocal(root));
        engine = app.engine();
        engine.callAttr("initialize", root.getAbsolutePath());
    }

    @After
    public void clean() throws Exception {
        if (device != null) device.stopNetwork();
        if (prefs != null) app.deleteSharedPreferences(prefs);
        if (root != null && root.isDirectory()) {
            try (var paths = Files.walk(root.toPath())) {
                for (var path :
                        paths.sorted(java.util.Comparator.reverseOrder())
                                .toArray(java.nio.file.Path[]::new)) Files.deleteIfExists(path);
            }
        }
    }

    private JSONObject call(String op, JSONObject input) throws Exception {
        String body =
                engine.callAttr("call", root.getAbsolutePath(), device, op, input.toString())
                        .toString();
        JSONObject result = new JSONObject(body);
        assertTrue(result.optString("error"), result.getBoolean("ok"));
        return result;
    }

    private String save(String title, String text, String... tags) throws Exception {
        return call(
                        "save",
                        new JSONObject()
                                .put("title", title)
                                .put("clean_content", text)
                                .put("manual_tags", new JSONArray(tags)))
                .getJSONObject("data")
                .getString("id");
    }

    private JSONObject get(String id) throws Exception {
        return call("article", new JSONObject().put("id", id)).getJSONObject("data");
    }

    private boolean step() {
        return engine.callAttr("step", root.getAbsolutePath(), device).toBoolean();
    }

    private static JSONObject modelForm(String endpoint) throws Exception {
        return new JSONObject()
                .put("model", "local-test")
                .put("key", "simulated-mobile-key")
                .put("base", endpoint);
    }

    private static MockResponse completions(String content) throws Exception {
        JSONObject message = new JSONObject().put("role", "assistant").put("content", content);
        String reply =
                new JSONObject()
                        .put(
                                "choices",
                                new JSONArray().put(new JSONObject().put("message", message)))
                        .toString();
        return new MockResponse().setHeader("Content-Type", "application/json").setBody(reply);
    }

    @Test
    public void interruptedRuntimeExtractionKeepsTheLibraryAndValidFiles() throws Exception {
        File cache = new File(root, "fixture-runtime");
        assertTrue(cache.mkdirs());
        File original = new File(app.getApplicationInfo().sourceDir);
        File bootstrap = new File(cache, "bootstrap.imy");
        try (var in = app.getAssets().open("chaquopy/bootstrap.imy")) {
            Files.copy(in, bootstrap.toPath());
        }
        File unrelated = new File(cache, "unrelated.imy");
        Files.write(unrelated.toPath(), new byte[] {0});
        String id = save("日记", "不受缓存修复影响。", "测试");
        assertEquals(0, RuntimeAssets.discardBrokenCopies(cache, original));
        assertTrue(bootstrap.isFile());
        byte[] damaged = Files.readAllBytes(bootstrap.toPath());
        damaged[damaged.length / 2] ^= 1;
        Files.write(bootstrap.toPath(), damaged);
        File truncated = new File(cache, "stdlib-common.imy");
        Files.write(truncated.toPath(), new byte[] {0, 1});
        assertEquals(2, RuntimeAssets.discardBrokenCopies(cache, original));
        assertFalse(truncated.exists());
        assertFalse(bootstrap.exists());
        assertTrue(unrelated.isFile());
        assertEquals("不受缓存修复影响。", get(id).getString("clean_content"));
    }

    @Test
    public void deviceOfflineGraphAndPersistence() throws Exception {
        device.vault.offline(true);
        String id = save("长江边的清晨", "用摄影记录江水的倒影。", "摄影");
        save("光圈", "镜头怎么选择？", "摄影");
        save("周日徒步", "户外摄影，先观察光线。", "摄影");
        String pending =
                call("save", new JSONObject().put("url", "https://mp.weixin.qq.com/s/test1234"))
                        .getJSONObject("data")
                        .getString("id");
        assertFalse(step());
        assertEquals("pending", get(pending).getString("fetch_status"));
        engine.callAttr("initialize", root.getAbsolutePath());
        assertEquals("长江边的清晨", get(id).getString("title"));
        JSONObject insights = call("insights", new JSONObject()).getJSONObject("data");
        assertFalse(insights.getBoolean("empty"));
        assertEquals(4, insights.getJSONObject("stats").getInt("articles"));
        assertEquals(1, insights.getJSONObject("stats").getInt("orphans"));
        JSONObject report = call("review", new JSONObject().put("days", 7)).getJSONObject("data");
        assertEquals(4, report.getInt("article_count"));
        assertTrue(report.getString("text").contains("摄影"));
        assertTrue(report.isNull("saved"));
    }

    @Test
    public void keystoreBoundToEndpoint() throws Exception {
        JSONObject form = modelForm("https://example.org/provider/v1/chat/completions/");
        device.vault.save(device.vault.checked(form), true);
        KeyVault again = new KeyVault(app, prefs);
        assertEquals("https://example.org/provider/v1", again.read().base);
        assertEquals("simulated-mobile-key", again.read().key);
        assertFalse(
                app.getSharedPreferences(prefs, Context.MODE_PRIVATE)
                        .getString("secret", "")
                        .contains("simulated"));
        assertFalse(again.publicConfig().toString().contains("simulated"));
        assertTrue(again.autoAi());
        assertEquals("simulated-mobile-key", again.checked(form.put("key", "")).key);
        try {
            again.checked(form.put("base", "https://elsewhere.example.org/v1"));
            fail("Key reuse");
        } catch (IllegalArgumentException expected) {
            assertTrue(expected.getMessage().contains("地址"));
        }
        assertEquals("", again.checked(form.put("clearKey", true)).key);
        for (String bad :
                new String[] {
                    "http://example.org",
                    "https://example.org/?key=secret",
                    "https://user:password@example.org/"
                }) {
            try {
                again.checked(modelForm(bad));
                fail("Unsafe address accepted");
            } catch (IllegalArgumentException expected) {
            }
        }
        again.clear();
        assertFalse(again.publicConfig().getBoolean("hasKey"));
        assertFalse(again.isConfigured());
    }

    @Test
    public void directCompatibleChatAndCitedReview() throws Exception {
        try (MockWebServer server = new MockWebServer()) {
            server.start(InetAddress.getByName("127.0.0.1"), 0);
            JSONObject form = modelForm("http://127.0.0.1:" + server.getPort() + "/v1");
            server.enqueue(completions("OK"));
            assertEquals("OK", new JSONObject(device.test(form)).getString("text"));
            RecordedRequest test = server.takeRequest(3, TimeUnit.SECONDS);
            assertNotNull(test);
            assertEquals("/v1/chat/completions", test.getPath());
            assertEquals("Bearer simulated-mobile-key", test.getHeader("Authorization"));
            JSONObject probe = new JSONObject(test.getBody().readUtf8());
            assertEquals("local-test", probe.getString("model"));
            assertEquals(1, probe.getJSONArray("messages").length());
            assertFalse(probe.getBoolean("stream"));
            String older = save("原有收藏", "胶片相机的光圈", "胶片");
            device.vault.save(device.vault.checked(form), true);
            String article = save("新收藏", "曝光和摄影的关系", "摄影");
            assertEquals("pending", get(article).getString("ai_status"));
            server.enqueue(
                    completions(
                            "{\"summary\":\"调整光圈控制曝光。\",\"key_points\":[\"光圈\"],"
                                + "\"tags\":[\"摄影\"],\"edges\":[{\"target\":\"1\",\"relation_type\":\"extends\",\"relation_desc\":\"曝光的实践\"}]}"));
            assertTrue(step());
            JSONObject result = get(article);
            assertEquals("done", result.getString("ai_status"));
            assertEquals("调整光圈控制曝光。", result.getString("summary"));
            assertEquals("新收藏", result.getString("title"));
            RecordedRequest request = server.takeRequest(3, TimeUnit.SECONDS);
            assertNotNull(request);
            String payload = request.getBody().readUtf8();
            assertTrue(payload.contains("曝光和摄影"));
            assertFalse(payload.contains(older));
            JSONObject edge =
                    call("snapshot", new JSONObject())
                            .getJSONObject("data")
                            .getJSONArray("edges")
                            .getJSONObject(0);
            assertEquals("ai", edge.getString("origin"));
            assertEquals("extends", edge.getString("relation_type"));
            server.enqueue(completions("主要关注摄影 [[1]]，可对照 [[2]]。"));
            JSONObject report =
                    call("review", new JSONObject().put("days", 30).put("ai", true))
                            .getJSONObject("data");
            assertTrue(report.getJSONObject("saved").getString("text").contains("[[2]]"));
            assertEquals(2, report.getJSONObject("saved").getJSONArray("citations").length());
            device.vault.offline(true);
            assertTrue(new JSONObject(device.test(form)).has("error"));
            assertEquals(3, server.getRequestCount());
        }
    }

    @Test
    public void localModelQueueIsIndependentAndCredentialBound() throws Exception {
        try (MockWebServer server = new MockWebServer()) {
            server.start(InetAddress.getByName("127.0.0.1"), 0);
            JSONObject form = modelForm("http://localhost:" + server.getPort() + "/v1");
            device.vault.save(device.vault.checked(form), true);
            long revision = device.modelRevision();
            assertTrue(device.isLocalModel());
            String link =
                    call("save", new JSONObject().put("url", "https://example.com/waiting"))
                            .getJSONObject("data")
                            .getString("id");
            String note = save("关掉网络", "这个随笔应该可以交给本机模型。");
            String path = root.getAbsolutePath();
            assertTrue(engine.callAttr("pending", path, device, true).toBoolean());
            assertTrue(engine.callAttr("pending", path, device, false).toBoolean());
            server.enqueue(completions("{\"summary\":\"本机整理完成\"}"));
            assertTrue(engine.callAttr("step", path, device, true).toBoolean());
            assertEquals("本机整理完成", get(note).getString("summary"));
            assertEquals("pending", get(link).getString("fetch_status"));
            assertFalse(engine.callAttr("step", path, device, true).toBoolean());
            assertEquals(1, server.getRequestCount());
            device.vault.save(device.vault.checked(form), false);
            server.enqueue(completions("过期请求不应到达"));
            assertTrue(new JSONObject(device.chat("{}", "[]", revision)).has("error"));
            assertEquals(1, server.getRequestCount());
            assertFalse(KeyVault.Model.local("https://localhost.example.com/v1"));
            assertFalse(KeyVault.Model.local("https://example.com/127.0.0.1"));
        }
    }

    @Test
    public void neverSendKeyAcrossARedirect() throws Exception {
        try (MockWebServer server = new MockWebServer()) {
            server.start(InetAddress.getByName("127.0.0.1"), 0);
            JSONObject form = modelForm("http://127.0.0.1:" + server.getPort() + "/v1");
            server.enqueue(
                    new MockResponse().setResponseCode(307).addHeader("Location", "/another"));
            server.enqueue(completions("unexpected"));
            assertTrue(new JSONObject(device.test(form)).has("error"));
            assertEquals(1, server.getRequestCount());
        }
    }

    @Test
    public void imagesAndPortableBackup() throws Exception {
        Bitmap bitmap = Bitmap.createBitmap(1200, 2600, Bitmap.Config.ARGB_8888);
        bitmap.eraseColor(0xffaaccee);
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.PNG, 98, bytes);
        bitmap.recycle();
        String name = device.media.store(bytes.toByteArray());
        assertTrue(MediaStoreLocal.NAME.matcher(name).matches());
        assertTrue(device.media.asData(name).startsWith("data:image/jpeg;base64,"));
        String id =
                call("save", new JSONObject().put("images", new JSONArray().put(name)))
                        .getJSONObject("data")
                        .getString("id");
        try (MockWebServer server = new MockWebServer()) {
            server.start(InetAddress.getByName("127.0.0.1"), 0);
            JSONObject form = modelForm("http://127.0.0.1:" + server.getPort() + "/v1");
            device.vault.save(device.vault.checked(form), false);
            server.enqueue(completions("{\"summary\":\"图片说明\",\"image_text\":\"图片中的文字\"}"));
            call("job", new JSONObject().put("action", "ai").put("id", id).put("vision", true));
            assertTrue(step());
            assertTrue(get(id).getString("clean_content").contains("图片中的文字"));
            RecordedRequest req = server.takeRequest(2, TimeUnit.SECONDS);
            assertNotNull(req);
            JSONArray parts =
                    new JSONObject(req.getBody().readUtf8())
                            .getJSONArray("messages")
                            .getJSONObject(1)
                            .getJSONArray("content");
            assertEquals(2, parts.length());
            assertEquals("image_url", parts.getJSONObject(1).getString("type"));
        }
        File backup = new File(root, "data.zip");
        JSONObject info =
                new JSONObject(
                        engine.callAttr(
                                        "document",
                                        root.getAbsolutePath(),
                                        "export",
                                        backup.getAbsolutePath())
                                .toString());
        assertEquals(1, info.getJSONObject("data").getInt("images"));
        call("delete", new JSONObject().put("id", id));
        assertFalse(new File(device.media.dir, name).exists());
        info =
                new JSONObject(
                        engine.callAttr(
                                        "document",
                                        root.getAbsolutePath(),
                                        "import",
                                        backup.getAbsolutePath())
                                .toString());
        assertEquals(1, info.getJSONObject("data").getInt("added"));
        assertTrue(new File(device.media.dir, name).isFile());
        assertTrue(get(id).getString("summary").contains("图片说明"));
    }

    @Test
    public void recognizeChineseScreenshotInAirplaneMode() throws Exception {
        device.vault.offline(true);
        Bitmap image = Bitmap.createBitmap(1080, 450, Bitmap.Config.ARGB_8888);
        // A transparent PNG is a common format for article text and diagrams.
        // Before conversion the dark foreground has no opaque background.
        image.eraseColor(0x00000000);
        android.graphics.Canvas canvas = new android.graphics.Canvas(image);
        android.graphics.Paint paint =
                new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        paint.setTextSize(60);
        paint.setColor(0xff101010);
        canvas.drawText("每天阅读一本书", 65, 123, paint);
        canvas.drawText("在森林里观察自然", 65, 215, paint);
        canvas.drawText("手机可以离线阅读", 65, 307, paint);
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        image.compress(Bitmap.CompressFormat.PNG, 100, bytes);
        image.recycle();
        String name = device.media.store(bytes.toByteArray());
        Bitmap jpeg =
                android.graphics.BitmapFactory.decodeFile(
                        new File(device.media.dir, name).getAbsolutePath());
        assertTrue(android.graphics.Color.red(jpeg.getPixel(30, 30)) > 240);
        jpeg.recycle();
        JSONObject result = OfflineOcr.read(app, device.media, new JSONArray().put(name));
        String text = result.getString("text");
        assertTrue(text, text.contains("阅读"));
        assertTrue(text, text.contains("森林"));
        assertEquals(1, result.getInt("pages"));
        assertTrue(device.isOffline());
    }

    @Test
    public void noPrivateHostsForWebpages() throws Exception {
        for (String addr :
                new String[] {
                    "127.0.0.1",
                    "0.0.0.0",
                    "10.0.2.2",
                    "169.254.169.254",
                    "192.168.2.1",
                    "::1",
                    "fd00::1"
                }) assertFalse(Device.isPublic(InetAddress.getByName(addr)));
        assertTrue(Device.isPublic(InetAddress.getByName("1.1.1.1")));
        assertTrue(device.page("http://127.0.0.1/").containsKey("error"));
    }

    private static final int MIB = 1024 * 1024;

    private static MockResponse gzipPage(int bytes) throws Exception {
        byte[] head = "<html><style>".getBytes(StandardCharsets.UTF_8);
        byte[] tail =
                ("</style><h1 id='activity-name'>最后一段</h1><div id='js_content'>"
                                + "<p>脚本和样式之后的正文也必须完整保存，最后还有一幅图。🍃</p>"
                                + "<img data-src='/end.jpg'></div></html>")
                        .getBytes(StandardCharsets.UTF_8);
        byte[] block = new byte[8192];
        Arrays.fill(block, (byte) 'x');
        Buffer compressed = new Buffer();
        try (GZIPOutputStream out = new GZIPOutputStream(compressed.outputStream())) {
            out.write(head);
            int left = bytes - head.length - tail.length;
            while (left > 0) {
                int count = Math.min(left, block.length);
                out.write(block, 0, count);
                left -= count;
            }
            out.write(tail);
        }
        return new MockResponse()
                .setHeader("Content-Type", "text/html; charset=utf-8")
                .setHeader("Content-Encoding", "gzip")
                .setChunkedBody(compressed, 127);
    }

    private static Map<String, Object> readFixture(MockResponse page) throws Exception {
        // Exercise OkHttp's transparent decoding without weakening the production URL policy.
        try (MockWebServer server = new MockWebServer()) {
            server.start(InetAddress.getByName("127.0.0.1"), 0);
            server.enqueue(page);
            Request request = new Request.Builder().url(server.url("/article")).build();
            try (Response response = new OkHttpClient().newCall(request).execute()) {
                return Device.readPage(response);
            }
        }
    }

    /** Exercise the same Java-to-Python call path as a real queued download. */
    public static final class PageFixture {
        final MockResponse response;
        String imageUrl;
        int imageCalls;

        PageFixture(MockResponse response) {
            this.response = response;
        }

        public Map<String, Object> page(String url) throws Exception {
            Map<String, Object> page = readFixture(response);
            if (page.containsKey("html")) page.put("url", url);
            return page;
        }

        public String image(String url, String referer) {
            imageCalls++;
            imageUrl = url;
            return "";
        }

        public boolean isOffline() {
            return false;
        }

        public boolean isConfigured() {
            return false;
        }

        public long modelRevision() {
            return 0;
        }
    }

    @Test
    public void wechatEquationsRemainInOrderAfterOfflineReopen() throws Exception {
        StringBuilder html = new StringBuilder("<div id='js_content'>");
        for (int i = 0; i < 236; i++) {
            html.append("<p>第")
                    .append(i)
                    .append("项<span class='inline-equation' ")
                    .append("data-formula='\\alpha_{")
                    .append(i)
                    .append("}'>")
                    .append("<span leaf><img data-src='/preview-")
                    .append(i)
                    .append(".png'></span></span>。</p>");
        }
        for (int i = 0; i < 17; i++) {
            html.append("<section data-formula-type='block-equation' data-formula='x^")
                    .append(i)
                    .append("'><img data-src='/block.png'></section>");
        }
        html.append("<img data-src='/diagram.jpg'></div>");
        PageFixture page = new PageFixture(new MockResponse().setBody(html.toString()));
        String id =
                call("save", new JSONObject().put("url", "https://mp.weixin.qq.com/s/math"))
                        .getJSONObject("data")
                        .getString("id");
        assertTrue(engine.callAttr("step", root.getAbsolutePath(), page).toBoolean());
        device.vault.offline(true);
        engine.callAttr("initialize", root.getAbsolutePath());
        JSONObject article = get(id);
        assertEquals("completed", article.getString("fetch_status"));
        String content = article.getString("clean_content");
        assertTrue(content.startsWith("第0项$$\\alpha_{0}$$。"));
        assertTrue(content.contains("第235项$$\\alpha_{235}$$。"));
        assertTrue(content.endsWith("$$\nx^16\n$$\n\n〔配图未保存〕"));
        assertEquals(253 * 4, content.length() - content.replace("$", "").length());
        assertEquals(1, page.imageCalls);
        assertEquals("https://mp.weixin.qq.com/diagram.jpg", page.imageUrl);
    }

    @Test
    public void acceptsTwentyMiBAndSavesLateBodyAfterSizeError() throws Exception {
        String url = "https://mp.weixin.qq.com/s/late";
        String id =
                call("save", new JSONObject().put("url", url).put("reflection", "留给周末"))
                        .getJSONObject("data")
                        .getString("id");
        PageFixture tooLarge = new PageFixture(gzipPage(20 * MIB + 1));
        assertTrue(engine.callAttr("step", root.getAbsolutePath(), tooLarge).toBoolean());
        JSONObject failed = get(id);
        assertEquals("failed", failed.getString("fetch_status"));
        assertTrue(
                failed.getString("fetch_error"),
                failed.getString("fetch_error").contains("20 MiB"));
        assertEquals("", failed.getString("clean_content"));
        assertNull(tooLarge.imageUrl);

        call("job", new JSONObject().put("id", id).put("action", "fetch"));
        PageFixture exact = new PageFixture(gzipPage(20 * MIB));
        assertTrue(engine.callAttr("step", root.getAbsolutePath(), exact).toBoolean());
        JSONObject article = get(id);
        assertEquals(
                article.getString("fetch_error"), "completed", article.getString("fetch_status"));
        assertEquals("最后一段", article.getString("title"));
        assertTrue(article.getString("clean_content").endsWith("最后还有一幅图。🍃\n\n〔配图未保存〕"));
        assertEquals("https://mp.weixin.qq.com/end.jpg", exact.imageUrl);
        assertEquals("留给周末", article.getString("reflection"));
        assertEquals(url, article.getString("url"));
        assertEquals("", article.getString("fetch_error"));
    }

    @Test
    public void rejectsOneExtraDecodedByteInsteadOfReturningAPrefix() throws Exception {
        Map<String, Object> page = readFixture(gzipPage(20 * MIB + 1));
        assertFalse(page.containsKey("html"));
        String error = (String) page.get("error");
        assertTrue(error.contains("20 MiB"));
        assertTrue(error.contains("链接已保留"));
        assertFalse(error.contains("网络"));
    }

    @Test
    public void knownLengthAboveOldLimitAndEarlyRejection() throws Exception {
        Buffer bytes = new Buffer();
        byte[] block = new byte[8192];
        Arrays.fill(block, (byte) 'x');
        for (int i = 0; i < 8 * MIB / block.length; ++i) bytes.write(block);
        bytes.writeByte('!');
        Map<String, Object> page = readFixture(new MockResponse().setBody(bytes));
        byte[] html = (byte[]) page.get("html");
        assertEquals(8 * MIB + 1, html.length);
        assertEquals('!', html[html.length - 1]);
        Map<String, Object> oversized =
                readFixture(new MockResponse().setHeader("Content-Length", 20 * MIB + 1));
        assertFalse(oversized.containsKey("html"));
        assertTrue(oversized.get("error").toString().contains("20 MiB"));
    }

    @Test
    public void pageCharsetAndNonHtmlErrorsRemainDistinct() throws Exception {
        String html = "<meta charset='GB18030'><title>移动端中文</title>";
        Buffer bytes = new Buffer().write(html.getBytes(Charset.forName("GB18030")));
        Map<String, Object> page =
                readFixture(
                        new MockResponse().setBody(bytes).setHeader("Content-Type", "text/html"));
        assertEquals(
                html,
                Python.getInstance()
                        .getModule("app.services.library_jobs")
                        .callAttr("_decode_page", page)
                        .toString());
        assertTrue(
                readFixture(new MockResponse().setResponseCode(403))
                        .get("error")
                        .toString()
                        .contains("403"));
        assertTrue(
                readFixture(new MockResponse().setHeader("Content-Type", "image/png"))
                        .get("error")
                        .toString()
                        .contains("不是网页"));
    }
}
