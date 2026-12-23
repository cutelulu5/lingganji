package cn.lingganji.mobile;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.NotificationManager;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.*;
import android.webkit.*;
import android.widget.*;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.core.graphics.Insets;
import androidx.core.view.*;
import androidx.webkit.*;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.*;
import java.util.concurrent.ExecutorService;

/**
 * A bundled React reader, reachable only at a synthetic, intercepted origin. No WebView navigation
 * to article pages. No local TCP port or universal JS interface.
 */
public final class MainActivity extends ComponentActivity {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String ENTRY = ORIGIN + "/app/index.html";
    private static final int PICK = 41, EXPORT = 42, IMPORT = 43, REMINDER = 44;
    private LingganjiApp app;
    private WebView web;
    private FrameLayout container;
    private boolean ready;
    private final ArrayDeque<String> events = new ArrayDeque<>();
    private Reply pending;
    private final Runnable changed = () -> event("changed", new JSONObject());

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        app = (LingganjiApp) getApplication();
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        if (Build.VERSION.SDK_INT >= 29) getWindow().setNavigationBarContrastEnforced(false);
        container = new FrameLayout(this);
        setContentView(container);
        ViewCompat.setOnApplyWindowInsetsListener(
                container,
                (view, insets) -> {
                    Insets safe =
                            insets.getInsets(
                                    WindowInsetsCompat.Type.systemBars()
                                            | WindowInsetsCompat.Type.displayCutout()
                                            | WindowInsetsCompat.Type.ime());
                    view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                    return WindowInsetsCompat.CONSUMED;
                });
        theme(false);
        setupWebView();
        getOnBackPressedDispatcher()
                .addCallback(
                        this,
                        new OnBackPressedCallback(true) {
                            @Override
                            public void handleOnBackPressed() {
                                if (!ready) {
                                    moveTaskToBack(true);
                                    return;
                                }
                                web.evaluateJavascript(
                                        "Boolean(window.onAndroidBack && window.onAndroidBack())",
                                        result -> {
                                            if (!"true".equals(result)) moveTaskToBack(true);
                                        });
                            }
                        });
        if (state == null) receive(getIntent());
    }

    private void theme(boolean dark) {
        int bg = Color.parseColor(dark ? "#15201D" : "#FAFAF6");
        container.setBackgroundColor(bg);
        if (web != null) web.setBackgroundColor(bg);
        WindowInsetsControllerCompat w = WindowCompat.getInsetsController(getWindow(), container);
        w.setAppearanceLightStatusBars(!dark);
        w.setAppearanceLightNavigationBars(!dark);
    }

    private void showError(String text) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setGravity(Gravity.CENTER);
        t.setPadding(48, 48, 48, 48);
        t.setTextColor(Color.parseColor("#174F41"));
        container.addView(t, new FrameLayout.LayoutParams(-1, -1));
    }

    private WebResourceResponse media(String name) {
        if (!MediaStoreLocal.NAME.matcher(name).matches()) return null;
        try {
            return new WebResourceResponse(
                    "image/jpeg", null, new FileInputStream(new File(app.device.media.dir, name)));
        } catch (FileNotFoundException e) {
            return null;
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupWebView() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            showError("请先更新系统的 Android System WebView，再打开灵感迹。");
            return;
        }
        WebViewAssetLoader assets =
                new WebViewAssetLoader.Builder()
                        .addPathHandler("/app/", new WebViewAssetLoader.AssetsPathHandler(this))
                        .addPathHandler("/media/", this::media)
                        .build();
        web = new WebView(this);
        container.addView(web, new FrameLayout.LayoutParams(-1, -1));
        web.setBackgroundColor(Color.parseColor("#FAFAF6"));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        s.setGeolocationEnabled(false);
        s.setTextZoom(100);
        s.setBlockNetworkLoads(true);
        CookieManager.getInstance().setAcceptCookie(false);
        web.setWebViewClient(
                new WebViewClientCompat() {
                    @Override
                    public WebResourceResponse shouldInterceptRequest(
                            @NonNull WebView view, @NonNull WebResourceRequest request) {
                        WebResourceResponse r = assets.shouldInterceptRequest(request.getUrl());
                        if (r != null) return r;
                        return new WebResourceResponse(
                                "text/plain",
                                "UTF-8",
                                403,
                                "Forbidden",
                                Collections.emptyMap(),
                                new ByteArrayInputStream(new byte[0]));
                    }

                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                        return !ENTRY.equals(r.getUrl().toString());
                    }

                    @Override
                    public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                        container.removeView(v);
                        v.destroy();
                        web = null;
                        ready = false;
                        recreate();
                        return true;
                    }
                });
        WebViewCompat.addWebMessageListener(
                web,
                "Lingganji",
                Collections.singleton(ORIGIN),
                (view, message, origin, mainFrame, proxy) -> {
                    if (!mainFrame || !ORIGIN.equals(origin.toString())) return;
                    try {
                        JSONObject msg = new JSONObject(message.getData());
                        handle(
                                msg.getString("op"),
                                msg.optJSONObject("args"),
                                new Reply(msg.getInt("id"), proxy));
                    } catch (Exception ignored) {
                        toast("操作未完成，请重试");
                    }
                });
        web.loadUrl(ENTRY);
    }

    private final class Reply {
        final int id;
        final JavaScriptReplyProxy proxy;

        Reply(int id, JavaScriptReplyProxy proxy) {
            this.id = id;
            this.proxy = proxy;
        }

        void send(String response) {
            // A library with many articles may be larger than a single IPC message.
            app.ui.post(
                    () -> {
                        if (web == null
                                || isDestroyed()
                                || !WebViewFeature.isFeatureSupported(
                                        WebViewFeature.WEB_MESSAGE_LISTENER)) return;
                        try {
                            for (int start = 0; start < response.length(); ) {
                                int end = Math.min(response.length(), start + 56000);
                                if (end < response.length()
                                        && Character.isHighSurrogate(response.charAt(end - 1)))
                                    end--;
                                proxy.postMessage(
                                        new JSONObject()
                                                .put("id", id)
                                                .put("part", response.substring(start, end))
                                                .put("last", end == response.length())
                                                .toString());
                                start = end;
                            }
                        } catch (Exception ignored) {
                            /* renderer closed while request was in flight */
                        }
                    });
        }

        void success(Object value) {
            try {
                send(new JSONObject().put("ok", true).put("data", value).toString());
            } catch (Exception e) {
                fail("无法读取数据");
            }
        }

        void fail(String reason) {
            try {
                send(new JSONObject().put("ok", false).put("error", reason).toString());
            } catch (Exception ignored) {
            }
        }
    }

    private void event(String type, Object value) {
        try {
            String json = new JSONObject().put("type", type).put("data", value).toString();
            if (ready && web != null) dispatch(json);
            else if (!"changed".equals(type)) events.add(json);
        } catch (Exception ignored) {
        }
    }

    private void dispatch(String json) {
        if (web != null)
            web.evaluateJavascript(
                    "window.onNativeEvent && window.onNativeEvent(JSON.parse("
                            + JSONObject.quote(json)
                            + "))",
                    null);
    }

    private void toast(String text) {
        Toast.makeText(this, text, Toast.LENGTH_SHORT).show();
    }

    private JSONObject config() throws Exception {
        NotificationManager nm = getSystemService(NotificationManager.class);
        boolean notifications = nm != null && nm.areNotificationsEnabled();
        return app.device
                .vault
                .publicConfig()
                .put("notifications", notifications)
                .put(
                        "version",
                        getPackageManager().getPackageInfo(getPackageName(), 0).versionName);
    }

    private void handle(String op, JSONObject args, Reply reply) {
        if (args == null) {
            reply.fail("参数缺失");
            return;
        }
        try {
            switch (op) {
                case "ready" -> {
                    ready = true;
                    reply.success(true);
                    while (!events.isEmpty()) dispatch(events.remove());
                    return;
                }
                case "theme" -> {
                    theme(args.optBoolean("dark"));
                    reply.success(true);
                    return;
                }
                case "browse" -> {
                    if (app.device.isOffline()) {
                        reply.fail("请先关闭离线模式");
                        return;
                    }
                    // Only an article ID crosses this boundary. The browser looks up the URL
                    // and its revision in the library and never receives this WebView's bridge.
                    startActivity(
                            new Intent(this, BrowserActivity.class)
                                    .putExtra("id", args.getString("id"))
                                    .putExtra("replace", args.optBoolean("replace"))
                                    .putExtra("dark", args.optBoolean("dark")));
                    reply.success(true);
                    return;
                }
                case "open" -> {
                    Uri url = Uri.parse(args.getString("url"));
                    if (!("http".equals(url.getScheme()) || "https".equals(url.getScheme()))
                            || url.getHost() == null
                            || url.getUserInfo() != null) {
                        reply.fail("仅能打开网页链接");
                        return;
                    }
                    startActivity(
                            new Intent(Intent.ACTION_VIEW, url)
                                    .addCategory(Intent.CATEGORY_BROWSABLE));
                    reply.success(true);
                    return;
                }
                case "share" -> {
                    Intent out =
                            new Intent(Intent.ACTION_SEND)
                                    .setType("text/plain")
                                    .putExtra(Intent.EXTRA_TEXT, args.getString("text"));
                    startActivity(Intent.createChooser(out, "分享灵感"));
                    reply.success(true);
                    return;
                }
                case "paste" -> {
                    ClipboardManager cm = getSystemService(ClipboardManager.class);
                    ClipData clip = cm == null ? null : cm.getPrimaryClip();
                    CharSequence content =
                            clip != null && clip.getItemCount() > 0
                                    ? clip.getItemAt(0).getText()
                                    : null;
                    reply.success(limit(content, 240000));
                    return;
                }
                case "copy" -> {
                    getSystemService(ClipboardManager.class)
                            .setPrimaryClip(ClipData.newPlainText("灵感迹", args.getString("text")));
                    reply.success(true);
                    return;
                }
                case "pickImage", "export", "import" -> {
                    if (pending != null) {
                        reply.fail("请先完成上一个选择");
                        return;
                    }
                    int code =
                            op.equals("pickImage") ? PICK : op.equals("export") ? EXPORT : IMPORT;
                    Intent doc =
                            new Intent(
                                            code == EXPORT
                                                    ? Intent.ACTION_CREATE_DOCUMENT
                                                    : Intent.ACTION_OPEN_DOCUMENT)
                                    .addCategory(Intent.CATEGORY_OPENABLE)
                                    .setType(
                                            code == PICK
                                                    ? "image/*"
                                                    : code == EXPORT ? "application/zip" : "*/*");
                    if (code == EXPORT)
                        doc.putExtra(Intent.EXTRA_TITLE, "灵感迹-" + LocalDate.now() + ".zip");
                    if (code == PICK) doc.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    pending = reply;
                    startActivityForResult(doc, code);
                    return;
                }
                case "reminder" -> {
                    if (pending != null) {
                        reply.fail("请先完成上一个操作");
                        return;
                    }
                    boolean enabled = args.getBoolean("enabled");
                    if (enabled
                            && Build.VERSION.SDK_INT >= 33
                            && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                                    != PackageManager.PERMISSION_GRANTED) {
                        pending = reply;
                        requestPermissions(
                                new String[] {Manifest.permission.POST_NOTIFICATIONS}, REMINDER);
                        return;
                    }
                    if (enabled
                            && !getSystemService(NotificationManager.class)
                                    .areNotificationsEnabled()) {
                        reply.fail("请先在系统设置中允许通知");
                        return;
                    }
                    app.reminder(enabled);
                    reply.success(config());
                    return;
                }
            }
        } catch (Exception e) {
            if (pending == reply) pending = null;
            reply.fail("当前设备无法完成此操作");
            return;
        }
        ExecutorService pool =
                op.equals("review") && args.optBoolean("ai")
                                || op.equals("testModel")
                                || op.equals("insights")
                                || op.equals("ocr")
                        ? app.longCalls
                        : app.actions;
        pool.execute(() -> background(op, args, reply));
    }

    private void background(String op, JSONObject args, Reply reply) {
        try {
            switch (op) {
                case "config" -> reply.success(config());
                case "ocr" -> {
                    try {
                        reply.success(
                                OfflineOcr.read(
                                        getApplicationContext(),
                                        app.device.media,
                                        args.getJSONArray("images")));
                    } catch (IllegalArgumentException e) {
                        throw e;
                    } catch (Exception | LinkageError e) {
                        reply.fail("图片识别未完成，请更换截图后重试");
                    }
                }
                case "offline" -> {
                    boolean offline = args.getBoolean("enabled");
                    app.device.vault.offline(offline);
                    if (offline) app.device.stopNetwork();
                    else app.schedulePending();
                    reply.success(config());
                }
                case "testModel" -> {
                    JSONObject result = new JSONObject(app.device.test(args));
                    if (result.has("error")) reply.fail(result.getString("error"));
                    else reply.success(true);
                }
                case "saveModel", "clearModel" -> {
                    KeyVault.Model model =
                            "saveModel".equals(op) ? app.device.vault.checked(args) : null;
                    app.engine().callAttr("reset_requests", app.root.getAbsolutePath());
                    app.device.stopNetwork();
                    if (model == null) app.device.vault.clear();
                    else app.device.vault.save(model, args.optBoolean("autoAi", false));
                    reply.success(config());
                }
                case "licenses" -> {
                    StringBuilder all = new StringBuilder();
                    for (String name :
                            new String[] {
                                "NOTICE.md", "LICENSE", "COPYING", "docs/THIRD_PARTY.txt"
                            }) {
                        try (InputStream f = getAssets().open(name)) {
                            all.append(
                                            new String(
                                                    MediaStoreLocal.read(f, 1024 * 1024),
                                                    StandardCharsets.UTF_8))
                                    .append("\n\n");
                        }
                    }
                    reply.success(all.toString());
                }
                default -> {
                    String response = app.call(op, args.toString());
                    reply.send(response);
                    if (op.equals("save") || op.equals("job")) app.schedulePending();
                }
            }
        } catch (IllegalArgumentException e) {
            reply.fail(e.getMessage() == null ? "请检查输入" : e.getMessage());
        } catch (Exception e) {
            if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE)
                    != 0) android.util.Log.e("Lingganji", "Error in " + op, e);
            reply.fail("操作未完成，请检查存储空间或稍后重试");
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent intent) {
        super.onActivityResult(code, result, intent);
        if (code < PICK || code > IMPORT || pending == null) return;
        Reply reply = pending;
        pending = null;
        if (result != RESULT_OK || intent == null) {
            reply.success(JSONObject.NULL);
            return;
        }
        app.longCalls.execute(
                () -> {
                    try {
                        if (code == PICK) {
                            reply.success(readImages(intent, true));
                            return;
                        }
                        Uri uri = intent.getData();
                        if (uri == null || !"content".equals(uri.getScheme())) {
                            reply.fail("无法访问此文件");
                            return;
                        }
                        File zip = File.createTempFile("library-", ".zip", getCacheDir());
                        try {
                            if (code == IMPORT)
                                try (InputStream in = getContentResolver().openInputStream(uri);
                                        OutputStream out = new FileOutputStream(zip)) {
                                    if (in == null) throw new IOException();
                                    MediaStoreLocal.copy(in, out, 520L * 1024 * 1024);
                                }
                            String response =
                                    app.engine()
                                            .callAttr(
                                                    "document",
                                                    app.root.getAbsolutePath(),
                                                    code == EXPORT ? "export" : "import",
                                                    zip.getAbsolutePath())
                                            .toString();
                            if (code == EXPORT && new JSONObject(response).getBoolean("ok"))
                                try (InputStream in = new FileInputStream(zip);
                                        OutputStream out =
                                                getContentResolver().openOutputStream(uri, "wt")) {
                                    if (out == null) throw new IOException();
                                    MediaStoreLocal.copy(in, out, 520L * 1024 * 1024);
                                }
                            reply.send(response);
                            if (code == IMPORT) app.changed();
                        } finally {
                            zip.delete();
                        }
                    } catch (Exception e) {
                        reply.fail("读写失败，请检查文件类型、权限和可用空间");
                    }
                });
    }

    @Override
    public void onRequestPermissionsResult(
            int code, @NonNull String[] perms, @NonNull int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code != REMINDER || pending == null) return;
        Reply r = pending;
        pending = null;
        if (results.length == 0 || results[0] != PackageManager.PERMISSION_GRANTED) {
            r.fail("未开启通知，可在系统设置中允许后重试");
            return;
        }
        app.reminder(true);
        try {
            r.success(config());
        } catch (Exception e) {
            r.fail("无法保存通知选项");
        }
    }

    private static String limit(CharSequence text, int length) {
        if (text == null) return "";
        return text.subSequence(0, Math.min(length, text.length())).toString().trim();
    }

    private JSONArray readImages(Intent i, boolean picker) throws Exception {
        Set<Uri> uris = new LinkedHashSet<>();
        if (picker && i.getData() != null) uris.add(i.getData());
        ClipData data = i.getClipData();
        if (data != null)
            for (int k = 0; k < Math.min(data.getItemCount(), 12); k++) {
                Uri u = data.getItemAt(k).getUri();
                if (u != null) uris.add(u);
            }
        if (!picker) {
            if (Intent.ACTION_SEND_MULTIPLE.equals(i.getAction())) {
                ArrayList<Uri> list = i.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (list != null) uris.addAll(list.subList(0, Math.min(list.size(), 12)));
            } else {
                Uri uri = i.getParcelableExtra(Intent.EXTRA_STREAM);
                if (uri != null) uris.add(uri);
            }
        }
        JSONArray names = new JSONArray();
        for (Uri uri : uris) {
            if (names.length() >= 12) break;
            try {
                names.put(app.device.media.fromUri(this, uri));
            } catch (Exception ignored) {
            }
        }
        if (names.length() == 0) throw new IOException();
        return names;
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        receive(i);
    }

    private void receive(Intent i) {
        if (i == null) return;
        String act = i.getAction();
        if ("cn.lingganji.REVIEW".equals(act)) {
            event("review", new JSONObject());
            return;
        }
        if (!Intent.ACTION_SEND.equals(act)
                && !Intent.ACTION_SEND_MULTIPLE.equals(act)
                && !Intent.ACTION_PROCESS_TEXT.equals(act)) return;
        app.longCalls.execute(
                () -> {
                    try {
                        String text =
                                limit(
                                        i.getCharSequenceExtra(
                                                Intent.ACTION_PROCESS_TEXT.equals(act)
                                                        ? Intent.EXTRA_PROCESS_TEXT
                                                        : Intent.EXTRA_TEXT),
                                        240000);
                        String title = limit(i.getCharSequenceExtra(Intent.EXTRA_SUBJECT), 260);
                        boolean pictures = i.getType() != null && i.getType().startsWith("image/");
                        JSONArray images = pictures ? readImages(i, false) : new JSONArray();
                        JSONObject incoming =
                                new JSONObject()
                                        .put("text", text)
                                        .put("title", title)
                                        .put("images", images);
                        app.ui.post(() -> event("incoming", incoming));
                    } catch (Exception e) {
                        app.ui.post(() -> toast("无法读取分享内容，请复制链接或选择图片"));
                    }
                });
    }

    @Override
    protected void onResume() {
        super.onResume();
        app.listener = changed;
        if (ready) changed.run();
    }

    @Override
    protected void onPause() {
        if (app.listener == changed) app.listener = null;
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            container.removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
