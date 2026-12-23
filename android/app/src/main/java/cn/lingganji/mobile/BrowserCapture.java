package cn.lingganji.mobile;

import android.os.SystemClock;
import android.util.Base64;

import okhttp3.HttpUrl;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.net.InetAddress;
import java.util.function.BooleanSupplier;

/** One user-initiated snapshot. Only the local Python parser calls its public methods. */
public final class BrowserCapture {
    private final Device device;
    private final JSONArray images;
    private final BooleanSupplier current;
    private final long started = SystemClock.elapsedRealtime();

    BrowserCapture(Device device, JSONArray images, BooleanSupplier current) {
        this.device = device;
        this.images = images;
        this.current = current;
    }

    public boolean active() {
        return current.getAsBoolean() && !device.isOffline();
    }

    public String image(String slot, String referer) {
        // The HTML can only reference numbered candidates from this snapshot.
        if (!active() || !slot.matches("https://capture\\.invalid/(?:[0-9]|1[01])")) return "";
        JSONObject item =
                images.optJSONObject(Integer.parseInt(slot.substring(slot.lastIndexOf('/') + 1)));
        if (item == null) return "";
        String encoded = item.optString("data");
        if (!encoded.isEmpty() && encoded.length() <= 1500000) {
            try {
                return device.media.store(Base64.decode(encoded, Base64.NO_WRAP));
            } catch (Exception ignored) {
                // A public image URL may still be available.
            }
        }
        for (String key : new String[] {"url", "fallback"}) {
            if (!active() || SystemClock.elapsedRealtime() - started > 55000) break;
            HttpUrl url = initialUrl(item.optString(key));
            if (url == null) continue;
            // Reuse the app's public-address checks and bounded decoder. No session cookies,
            // page query string or other headers are forwarded to a third-party image host.
            String name = device.image(url.toString(), referer);
            if (!name.isEmpty()) return name;
        }
        return "";
    }

    static HttpUrl initialUrl(String input) {
        if (input == null || input.length() > 8192 || input.contains("\\")) return null;
        HttpUrl url = HttpUrl.parse(input);
        if (url == null
                || url.port() != (url.isHttps() ? 443 : 80)
                || !url.username().isEmpty()
                || !url.password().isEmpty()) return null;
        String host = url.host();
        if (!host.contains(".")
                || host.endsWith(".")
                || host.endsWith(".internal")
                || host.equals("appassets.androidplatform.net")
                || host.endsWith(".localhost")
                || host.endsWith(".local")
                || host.matches("[0-9.]+")
                || host.contains(":")) return null;
        try {
            return Device.publicUrl(url);
        } catch (IOException ex) {
            return null;
        }
    }

    static HttpUrl webUrl(String input) {
        HttpUrl url = initialUrl(input);
        return url != null && input.regionMatches(true, 0, "https://", 0, 8) ? url : null;
    }

    /** Called off the UI thread for both main navigations and embedded resources. */
    static boolean publicHost(HttpUrl url) {
        if (url == null) return false;
        try {
            InetAddress[] addresses = InetAddress.getAllByName(url.host());
            for (InetAddress address : addresses) if (!Device.isPublic(address)) return false;
            return addresses.length > 0;
        } catch (IOException | SecurityException ex) {
            return false;
        }
    }

    static boolean matchesOriginal(HttpUrl original, HttpUrl page) {
        if (original == null || page == null) return false;
        String from = original.topPrivateDomain(), to = page.topPrivateDomain();
        if ("xhslink.com".equals(from) && "xiaohongshu.com".equals(to))
            return page.encodedPath().matches("/(explore|discovery/item)/[^/]+/?");
        if ("b23.tv".equals(from) && "bilibili.com".equals(to))
            return page.encodedPath().startsWith("/video/");
        if (!original.host().equals(page.host()) && (from == null || !from.equals(to)))
            return false;
        // A login, recommendation or another pin must not replace the original article.
        for (String key : new String[] {"id", "article_id", "post_id", "__biz", "mid", "idx"}) {
            String identifier = original.queryParameter(key);
            if (identifier != null && !identifier.equals(page.queryParameter(key))) return false;
        }
        String route = original.fragment();
        if (route != null
                && (route.startsWith("/") || route.startsWith("!"))
                && !route.equals(page.fragment())) return false;
        return original.encodedPath()
                .replaceFirst("/+$", "")
                .equals(page.encodedPath().replaceFirst("/+$", ""));
    }
}
