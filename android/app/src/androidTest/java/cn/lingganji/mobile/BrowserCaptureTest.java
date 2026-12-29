package cn.lingganji.mobile;

import static org.junit.Assert.*;

import android.annotation.SuppressLint;
import android.graphics.Bitmap;
import android.util.Base64;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/** The packaged script runs in a real Android WebView with networking blocked. */
@RunWith(AndroidJUnit4.class)
public class BrowserCaptureTest {
    private static final String PIN = "https://www.zhihu.com/pin/12345";
    private LingganjiApp app;
    private String script, name;
    private File root;
    private Device device;

    @Before
    public void prepare() throws Exception {
        app =
                (LingganjiApp)
                        InstrumentationRegistry.getInstrumentation()
                                .getTargetContext()
                                .getApplicationContext();
        name = "browser-fixture-" + UUID.randomUUID();
        root = new File(app.getCacheDir(), name);
        device = new Device(new KeyVault(app, name), new MediaStoreLocal(root));
        app.engine().callAttr("initialize", root.getAbsolutePath());
        try (var in = app.getAssets().open("browser-capture.js")) {
            script = new String(MediaStoreLocal.read(in, 128 * 1024), StandardCharsets.UTF_8);
        }
    }

    @After
    public void clean() throws Exception {
        device.stopNetwork();
        app.deleteSharedPreferences(name);
        try (var paths = Files.walk(root.toPath())) {
            for (var path :
                    paths.sorted(java.util.Comparator.reverseOrder())
                            .toArray(java.nio.file.Path[]::new)) Files.deleteIfExists(path);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private JSONObject extract(String url, String body) throws Exception {
        CompletableFuture<String> result = new CompletableFuture<>();
        WebView[] views = new WebView[1];
        InstrumentationRegistry.getInstrumentation()
                .runOnMainSync(
                        () -> {
                            WebView view = new WebView(app);
                            views[0] = view;
                            view.getSettings().setBlockNetworkLoads(true);
                            view.getSettings().setAllowFileAccess(false);
                            view.getSettings().setAllowContentAccess(false);
                            view.getSettings().setJavaScriptEnabled(true);
                            view.layout(0, 0, 1080, 2000);
                            view.setWebViewClient(
                                    new WebViewClient() {
                                        @Override
                                        public void onPageFinished(WebView page, String finalUrl) {
                                            page.evaluateJavascript(script, result::complete);
                                        }
                                    });
                            view.loadDataWithBaseURL(
                                    url,
                                    "<!doctype html><meta charset=utf-8>" + body,
                                    "text/html",
                                    "utf-8",
                                    null);
                        });
        try {
            return new JSONObject(result.get(12, TimeUnit.SECONDS));
        } finally {
            InstrumentationRegistry.getInstrumentation().runOnMainSync(views[0]::destroy);
        }
    }

    @Test
    public void onlyOriginalSecurePagesAndPublicPhotoSlots() throws Exception {
        for (String value :
                new String[] {
                    "file:///sdcard/local",
                    "content://test/path",
                    "data:text/html,hi",
                    "javascript:alert(1)",
                    "intent://other",
                    "https://localhost/",
                    "https://127.0.0.1/",
                    "https://10.0.2.2/",
                    "https://[::1]/",
                    "https://printer.local/",
                    "https://a.b:9999/",
                    "https://appassets.androidplatform.net/media/a.jpg",
                    "https://user:pw@www.zhihu.com/"
                }) assertNull(value, BrowserCapture.initialUrl(value));
        assertEquals(PIN, BrowserCapture.initialUrl(PIN.replace("https:", "http:")).toString());
        assertNull(BrowserCapture.webUrl("http://www.zhihu.com/"));
        assertFalse(
                BrowserCapture.matchesOriginal(
                        BrowserCapture.webUrl("https://example.org/a?id=1"),
                        BrowserCapture.webUrl("https://example.org/a?id=2")));
        assertFalse(
                BrowserCapture.matchesOriginal(
                        BrowserCapture.webUrl("https://example.org/#/post/1"),
                        BrowserCapture.webUrl("https://example.org/#/post/2")));
        assertTrue(
                BrowserCapture.matchesOriginal(
                        BrowserCapture.webUrl(PIN + "?scene=share"),
                        BrowserCapture.webUrl(PIN + "/")));
        for (String page :
                new String[] {
                    PIN + "8",
                    "https://www.zhihu.com/signin",
                    "https://zhihu.com.example.org/pin/12345"
                })
            assertFalse(
                    BrowserCapture.matchesOriginal(
                            BrowserCapture.webUrl(PIN), BrowserCapture.webUrl(page)));
        BrowserCapture access =
                new BrowserCapture(
                        device,
                        new JSONArray().put(new JSONObject().put("url", "https://127.0.0.1")),
                        () -> true);
        assertEquals("", access.image("file:///tmp/forbidden", PIN));
        assertEquals("", access.image("https://capture.invalid/0", PIN));
        assertEquals("", access.image("https://capture.invalid/99", PIN));
    }

    @Test
    public void verificationFormsAndMissingBodyAreNotClipped() throws Exception {
        assertEquals(
                "verify",
                extract(PIN, "<meta id='zh-zse-ck'><div>欢迎来到知乎</div>").getString("error"));
        assertEquals(
                "verify",
                extract(
                                PIN,
                                "<main>验证<form><input type=password"
                                        + " value='not-an-article'></form></main>")
                        .getString("error"));
        assertEquals(
                "verify",
                extract("https://news.example.org/login", "<main>Sign in</main>")
                        .getString("error"));
        assertEquals(
                "empty", extract(PIN, "<main>请打开应用<aside>推荐</aside></main>").getString("error"));
        assertEquals(
                "expand",
                extract(PIN, "<main><div class='ztext'>预览片段<button>展开全文</button></div></main>")
                        .getString("error"));
    }

    @Test
    public void desktopCardAndGenericArticleKeepOnlyReadingContent() throws Exception {
        JSONObject desktop =
                extract(
                        PIN,
                        "<main><div class='PinItem'><div class='AuthorInfo-name'>作者甲</div><div"
                                + " class='RichContent'><div class='RichContent-inner'><span"
                                + " class='RichText'>测试内容</span></div><div class='RichText'><img"
                                + " data-original='/large.jpg' src='/small.jpg'></div><div"
                                + " class='CommentItem'><img"
                                + " src='/comment.png'>评论</div></div></div></main>");
        assertEquals(1, desktop.getJSONArray("images").length());
        assertEquals(
                "https://www.zhihu.com/large.jpg",
                desktop.getJSONArray("images").getJSONObject(0).getString("url"));
        JSONObject article =
                extract(
                        "https://news.example.org/a",
                        "<article><h1>小标题</h1><p>这里有<strong>重点</strong>和<a"
                            + " href='/more'>链接</a>。</p><a href='javascript:alert(12)'>无效</a><span"
                            + " data-formula='a_2'></span><script>window.mockPrivate='secret'</script><form><input"
                            + " value='secret'></form><p style='display:none'>隐藏内容</p><div"
                            + " contenteditable>私人草稿</div><footer>相关链接</footer></article>");
        String html = article.getString("html");
        assertTrue(html.contains("<strong>重点</strong>"));
        assertTrue(html.contains("https://news.example.org/more"));
        assertTrue(html.contains("a_2"));
        for (String excluded : new String[] {"javascript:", "secret", "隐藏内容", "私人草稿", "相关链接"})
            assertFalse(html.contains(excluded));
    }

    @Test
    public void wechatFiguresKeepTheirSlotsAndRepeatedOccurrences() throws Exception {
        StringBuilder body = new StringBuilder("<div id='js_content'>");
        for (int i = 0; i < 11; i++) {
            body.append("<p>段落")
                    .append(i)
                    .append("</p><figure><span><img data-src='/")
                    .append(i)
                    .append(".png' src='/loading'></span></figure><p>图注")
                    .append(i)
                    .append("</p>");
        }
        body.append("<p>再看<img data-src='/0.png'>结尾</p></div>");
        JSONObject clip = extract("https://mp.weixin.qq.com/s/fixture", body.toString());
        String html = clip.getString("html");
        JSONArray images = clip.getJSONArray("images");
        assertEquals(11, images.length());
        for (int i = 0; i < 11; i++) {
            assertEquals(
                    "https://mp.weixin.qq.com/" + i + ".png",
                    images.getJSONObject(i).getString("url"));
            int start = html.indexOf("<p>段落" + i + "</p>");
            int image = html.indexOf("<img src=\"https://capture.invalid/" + i + "\">");
            int caption = html.indexOf("<p>图注" + i + "</p>");
            assertTrue(start >= 0 && start < image && image < caption);
        }
        assertTrue(html.contains("再看<img src=\"https://capture.invalid/0\">结尾"));
    }

    @Test
    public void mobileCarouselAndTextSurviveRealJpegStorage() throws Exception {
        Bitmap bitmap = Bitmap.createBitmap(120, 100, Bitmap.Config.ARGB_8888);
        bitmap.eraseColor(0xff115544);
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, output);
        bitmap.recycle();
        String inline =
                "data:image/png;base64,"
                        + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP);
        JSONObject clip =
                extract(
                        PIN,
                        "<div class='WechatShareImage'><img src='/share.jpg'></div><main"
                            + " class='App-main'><div class='NoIdeaSwiper-Container'><img src='"
                                + inline
                                + "'><img src='"
                                + inline
                                + "'></div><div><img src='/unrelated.jpg'></div><div"
                                + " class='PinContentItem-wrap'><div class='AuthorInfo'><img"
                                + " class='Avatar' src='/me.jpg'><span"
                                + " class='AuthorInfo-name'>作者乙</span></div><div"
                                + " class='ztext'>测试里的标题 |"
                                + "<p>从网页保存的内容，一起看看两处不同的长段落。</p><p>正文的最后一句话。</p></div><div"
                                + " class='PinContentItemFooter'>赞同 8</div></div></main>");
        String html = clip.getString("html");
        assertTrue(html.contains("<title>测试里的标题</title>"));
        assertTrue(html.contains("作者乙"));
        assertTrue(html.contains("正文的最后一句话"));
        assertFalse(html.contains("赞同"));
        assertTrue(html.contains("data-gallery"));
        assertEquals(1, clip.getJSONArray("images").length());
        BrowserCapture photos = new BrowserCapture(device, clip.getJSONArray("images"), () -> true);
        String path = root.getAbsolutePath();
        JSONObject request =
                new JSONObject().put("url", PIN).put("fetch", false).put("reflection", "保留想法");
        JSONObject created =
                new JSONObject(
                        app.engine()
                                .callAttr("call", path, device, "save", request.toString())
                                .toString());
        String id = created.getJSONObject("data").getString("id");
        JSONObject target =
                new JSONObject(app.engine().callAttr("browser", path, device, id).toString())
                        .getJSONObject("data");
        JSONObject result =
                new JSONObject(
                        app.engine()
                                .callAttr(
                                        "browser",
                                        path,
                                        device,
                                        id,
                                        target.getLong("revision"),
                                        PIN,
                                        html,
                                        photos)
                                .toString());
        assertTrue(result.toString(), result.getBoolean("ok"));
        assertEquals(1, result.getJSONObject("data").getInt("images"));
        device.vault.offline(true);
        app.engine().callAttr("initialize", path);
        JSONObject article =
                new JSONObject(
                                app.engine()
                                        .callAttr(
                                                "call",
                                                path,
                                                device,
                                                "article",
                                                new JSONObject().put("id", id).toString())
                                        .toString())
                        .getJSONObject("data");
        assertEquals("保留想法", article.getString("reflection"));
        assertEquals("作者乙", article.getString("author"));
        assertEquals("completed", article.getString("fetch_status"));
        assertTrue(article.getString("clean_content").contains("正文的最后一句话"));
        assertFalse(article.getString("clean_content").contains("![配图]"));
        assertTrue(
                device.media
                        .asData(article.getJSONArray("images").getString(0))
                        .startsWith("data:image/jpeg;base64,/9j/"));
        assertFalse(photos.active());
    }
}
