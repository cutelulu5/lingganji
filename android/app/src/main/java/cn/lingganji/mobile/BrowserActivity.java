package cn.lingganji.mobile;

import android.annotation.SuppressLint;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.*;
import android.widget.*;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.Profile;
import androidx.webkit.WebStorageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import okhttp3.HttpUrl;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

/**
 * A foreground, unprivileged WebView. No asset loader, native message listener or JS interface.
 * Only a native button can initiate a read of the currently displayed top frame.
 */
public final class BrowserActivity extends ComponentActivity {
    private LingganjiApp app;
    private String id, script;
    private long revision;
    private HttpUrl original;
    private WebView page;
    private WebStorage storage;
    private CookieManager cookies;
    private FrameLayout viewport;
    private TextView host, hint;
    private Button save;
    private ImageButton refresh;
    private ProgressBar progress;
    private boolean busy, failed, ready, loaded;
    private volatile int generation;
    private volatile boolean closed;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        app = (LingganjiApp) getApplication();
        id = getIntent().getStringExtra("id");
        if (id == null) {
            exit("没有找到这条收藏");
            return;
        }
        if (app.device.isOffline()) {
            exit("请先关闭离线模式");
            return;
        }
        layout(getIntent().getBooleanExtra("dark", false));
        getOnBackPressedDispatcher()
                .addCallback(
                        this,
                        new OnBackPressedCallback(true) {
                            @Override
                            public void handleOnBackPressed() {
                                if (!busy && page != null && page.canGoBack()) page.goBack();
                                else exit("");
                            }
                        });
        app.actions.execute(this::prepare);
    }

    private void layout(boolean dark) {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        if (Build.VERSION.SDK_INT >= 29) getWindow().setNavigationBarContrastEnforced(false);
        setContentView(R.layout.browser);
        View root = findViewById(R.id.browser_root);
        ViewCompat.setOnApplyWindowInsetsListener(
                root,
                (view, insets) -> {
                    Insets safe =
                            insets.getInsets(
                                    WindowInsetsCompat.Type.systemBars()
                                            | WindowInsetsCompat.Type.displayCutout()
                                            | WindowInsetsCompat.Type.ime());
                    view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                    return WindowInsetsCompat.CONSUMED;
                });
        var bars = WindowCompat.getInsetsController(getWindow(), root);
        bars.setAppearanceLightStatusBars(!dark);
        bars.setAppearanceLightNavigationBars(!dark);
        int ink = Color.parseColor(dark ? "#EDF3EA" : "#202F29");
        int muted = Color.parseColor(dark ? "#A4B6AB" : "#66746D");
        int accent = Color.parseColor(dark ? "#A7D8B4" : "#174F41");
        root.setBackgroundColor(Color.parseColor(dark ? "#15201D" : "#FAFAF6"));
        ((TextView) findViewById(R.id.browser_title)).setTextColor(ink);
        host = findViewById(R.id.browser_host);
        host.setTextColor(muted);
        hint = findViewById(R.id.browser_hint);
        hint.setTextColor(muted);
        ImageButton close = findViewById(R.id.browser_close);
        close.setColorFilter(ink);
        close.setOnClickListener(v -> exit(""));
        refresh = findViewById(R.id.browser_refresh);
        refresh.setColorFilter(ink);
        refresh.setEnabled(false);
        refresh.setOnClickListener(
                v -> {
                    if (page == null || busy) return;
                    if (BrowserCapture.matchesOriginal(
                            original, BrowserCapture.webUrl(page.getUrl()))) page.reload();
                    else page.loadUrl(original.toString());
                });
        progress = findViewById(R.id.browser_progress);
        progress.setProgressTintList(ColorStateList.valueOf(accent));
        viewport = findViewById(R.id.browser_page);
        save = findViewById(R.id.browser_save);
        GradientDrawable background = new GradientDrawable();
        background.setColor(accent);
        background.setCornerRadius(14 * getResources().getDisplayMetrics().density);
        save.setBackground(
                new RippleDrawable(ColorStateList.valueOf(0x30ffffff), background, null));
        save.setTextColor(dark ? Color.parseColor("#102F24") : Color.WHITE);
        save.setOnClickListener(v -> capture());
        controls();
    }

    private void prepare() {
        try (InputStream in = getAssets().open("browser-capture.js")) {
            String js = new String(MediaStoreLocal.read(in, 128 * 1024), StandardCharsets.UTF_8);
            JSONObject response =
                    new JSONObject(
                            app.engine()
                                    .callAttr("browser", app.root.getAbsolutePath(), app.device, id)
                                    .toString());
            if (!response.getBoolean("ok")) {
                app.ui.post(() -> exit(response.optString("error")));
                return;
            }
            JSONObject target = response.getJSONObject("data");
            if (target.getBoolean("hasText") && !getIntent().getBooleanExtra("replace", false)) {
                app.ui.post(() -> exit("正文已更新，请重新打开收藏"));
                return;
            }
            HttpUrl url = BrowserCapture.initialUrl(target.getString("url"));
            if (url == null) {
                app.ui.post(() -> exit("仅支持公开的 HTTPS 网页"));
                return;
            }
            long version = target.getLong("revision");
            app.ui.post(
                    () -> {
                        if (closed) return;
                        original = url;
                        revision = version;
                        script = js;
                        try {
                            openPage();
                        } catch (RuntimeException error) {
                            exit("无法打开网页，请更新 Android System WebView");
                        }
                    });
        } catch (Exception ex) {
            app.ui.post(() -> exit("无法打开这条收藏，请返回后重试"));
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void openPage() {
        if (app.device.isOffline()) {
            exit("请先关闭离线模式");
            return;
        }
        host.setText(original.host());
        page = new WebView(this);
        // Must set a profile before touching any other WebView API. Never clear the
        // reader's WebStorage, which contains reading positions and theme choices.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            WebViewCompat.setProfile(page, "lingganji-browser");
            Profile profile = WebViewCompat.getProfile(page);
            storage = profile.getWebStorage();
            cookies = profile.getCookieManager();
            profile.getServiceWorkerController()
                    .getServiceWorkerWebSettings()
                    .setBlockNetworkLoads(true);
        } else {
            cookies = CookieManager.getInstance();
            ServiceWorkerController.getInstance()
                    .getServiceWorkerWebSettings()
                    .setBlockNetworkLoads(true);
        }
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(page, false);
        WebSettings s = page.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(storage != null);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(true); // WebChromeClient declines all new windows.
        s.setGeolocationEnabled(false);
        s.setSafeBrowsingEnabled(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        page.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        page.setDownloadListener((url, agent, disposition, type, length) -> {});
        page.setWebViewClient(new BrowserClient());
        page.setWebChromeClient(
                new WebChromeClient() {
                    @Override
                    public void onProgressChanged(WebView view, int value) {
                        progress.setProgress(value);
                        progress.setVisibility(value == 100 ? View.INVISIBLE : View.VISIBLE);
                    }

                    @Override
                    public void onPermissionRequest(PermissionRequest request) {
                        request.deny();
                    }
                });
        viewport.addView(page, new FrameLayout.LayoutParams(-1, -1));
        // Also clear any session left by a previous process death before visiting the site.
        clearSession(
                () -> {
                    if (closed || page == null) return;
                    if (app.device.isOffline()) {
                        exit("请先关闭离线模式");
                        return;
                    }
                    page.loadUrl(original.toString());
                    controls();
                });
    }

    private void clearSession(Runnable after) {
        if (storage != null
                && WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
            WebStorageCompat.deleteBrowsingData(storage, after);
        } else if (cookies != null) {
            if (storage != null) storage.deleteAllData();
            cookies.removeAllCookies(ignored -> after.run());
        }
    }

    private void controls() {
        boolean enabled = !busy && ready && !failed && !closed;
        save.setEnabled(enabled);
        save.setAlpha(enabled || busy ? 1 : 0.5f);
        save.setText(busy ? R.string.browser_saving : R.string.browser_save);
        refresh.setEnabled(!busy && page != null);
    }

    private final class BrowserClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return closed
                    || app.device.isOffline()
                    || BrowserCapture.webUrl(request.getUrl().toString()) == null;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(
                @NonNull WebView view, @NonNull WebResourceRequest request) {
            if (!request.isForMainFrame()
                    && "data".equals(request.getUrl().getScheme())
                    && request.getUrl().getSchemeSpecificPart().startsWith("image/")) return null;
            if (!closed
                    && !app.device.isOffline()
                    && BrowserCapture.publicHost(
                            BrowserCapture.webUrl(request.getUrl().toString()))) return null;
            return new WebResourceResponse(
                    "text/plain",
                    "UTF-8",
                    403,
                    "Forbidden",
                    Collections.emptyMap(),
                    new ByteArrayInputStream(new byte[0]));
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap icon) {
            generation++;
            busy = false;
            ready = false;
            loaded = false;
            failed = false;
            HttpUrl current = BrowserCapture.webUrl(url);
            if (current == null || app.device.isOffline()) {
                view.stopLoading();
                host.setText("");
                failed = true;
                hint.setText("无法打开此链接，请返回原文");
            } else {
                host.setText(current.host());
                hint.setText(R.string.browser_loading);
            }
            controls();
        }

        @Override
        public void onReceivedHttpError(
                WebView view, WebResourceRequest request, WebResourceResponse error) {
            // A first 403 may contain the site's *own* verification page. Let it finish
            // and navigate normally, without treating it as the article.
            if (!request.isForMainFrame()) return;
            failed = true;
            hint.setText(
                    error.getStatusCode() == 403 || error.getStatusCode() == 401
                            ? "请按网页提示完成验证，或稍后刷新"
                            : "网站暂时没有返回正文，请稍后刷新");
            controls();
        }

        @Override
        public void onReceivedError(
                WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            failed = true;
            hint.setText("网页加载失败，请检查网络后刷新");
            controls();
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (closed || busy || failed || !url.equals(view.getUrl())) return;
            loaded = true;
            showLocation(url);
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
            // Some sites complete sign-in with pushState, without a new document.
            if (loaded && !closed && !failed && !busy) showLocation(url);
        }

        private void showLocation(String url) {
            HttpUrl current = BrowserCapture.webUrl(url);
            host.setText(current == null ? "" : current.host());
            ready = BrowserCapture.matchesOriginal(original, current);
            if (ready) hint.setText(R.string.browser_hint);
            else hint.setText("请完成验证后回到原文，或点右上角重新打开");
            controls();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail details) {
            viewport.removeView(view);
            view.destroy();
            page = null;
            exit("网页进程已关闭，原收藏已保留");
            return true;
        }
    }

    private void capture() {
        if (page == null || busy || !ready || failed || closed) return;
        HttpUrl url = BrowserCapture.webUrl(page.getUrl());
        if (!BrowserCapture.matchesOriginal(original, url) || app.device.isOffline()) {
            hint.setText("请联网返回刚才的原文再保存");
            return;
        }
        busy = true;
        controls();
        hint.setText(R.string.browser_progress);
        int token = ++generation;
        // Page-controlled values are never evaluated as code or used as a database key.
        Runnable timeout =
                () -> {
                    if (active(token)) {
                        generation++;
                        retry("网页没有响应，请刷新后再试");
                    }
                };
        app.ui.postDelayed(timeout, 15000);
        page.evaluateJavascript(
                script,
                json -> {
                    app.ui.removeCallbacks(timeout);
                    if (!active(token)) return;
                    if (!url.equals(BrowserCapture.webUrl(page.getUrl()))) {
                        retry("网页已切换，请回到原文再保存");
                        return;
                    }
                    String base = url.newBuilder().query(null).fragment(null).build().toString();
                    app.longCalls.execute(() -> store(token, base, json));
                });
    }

    private boolean active(int token) {
        return !closed && generation == token;
    }

    private void store(int token, String url, String json) {
        String feedback;
        boolean saved = false;
        try {
            if (!active(token)) return;
            if (json == null || json.length() > 4000000 || !json.startsWith("{")) {
                throw new IllegalArgumentException();
            }
            JSONObject result = new JSONObject(json);
            if (result.has("error")) {
                feedback =
                        switch (result.optString("error")) {
                            case "verify" -> "请先完成网站验证，看到正文后再保存";
                            case "expand" -> "请在网页中展开全文后再保存";
                            case "large" -> "网页内容过大，请返回后分段补充正文";
                            default -> "没有找到正文，请等网页加载完成或手动补充";
                        };
            } else {
                JSONArray images = result.getJSONArray("images");
                String html = result.getString("html");
                if (images.length() > 12 || html.length() > 1500000)
                    throw new IllegalArgumentException();
                BrowserCapture pictures =
                        new BrowserCapture(app.device, images, () -> active(token));
                JSONObject response =
                        new JSONObject(
                                app.engine()
                                        .callAttr(
                                                "browser",
                                                app.root.getAbsolutePath(),
                                                app.device,
                                                id,
                                                revision,
                                                url,
                                                html,
                                                pictures)
                                        .toString());
                saved = response.getBoolean("ok");
                if (saved) {
                    JSONObject data = response.getJSONObject("data");
                    int n = data.getInt("images");
                    feedback = n == 0 ? "正文已保存" : "已保存正文和 " + n + " 张图片";
                    if (data.getInt("missed") > 0 || result.optBoolean("extra"))
                        feedback += "，部分图片未保存";
                } else feedback = response.getString("error");
            }
        } catch (Exception error) {
            feedback = "暂时无法提取正文，请刷新网页后再试";
        }
        String message = feedback;
        boolean done = saved;
        app.ui.post(
                () -> {
                    if (!active(token)) return;
                    if (done) exit(message);
                    else retry(message);
                });
    }

    private void retry(String message) {
        busy = false;
        hint.setText(message);
        controls();
    }

    private void exit(String message) {
        if (closed) return;
        closed = true;
        if (!message.isEmpty()) Toast.makeText(this, message, Toast.LENGTH_LONG).show();
        finish();
    }

    @Override
    protected void onPause() {
        if (page != null) page.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (page != null) page.onResume();
    }

    @Override
    protected void onDestroy() {
        closed = true;
        if (page != null) {
            viewport.removeView(page);
            page.stopLoading();
            page.destroy();
            page = null;
        }
        if (cookies != null) {
            cookies.setAcceptCookie(false);
            clearSession(() -> {});
        }
        super.onDestroy();
    }
}
