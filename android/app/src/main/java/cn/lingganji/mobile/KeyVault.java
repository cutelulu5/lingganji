package cn.lingganji.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import okhttp3.HttpUrl;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Only ciphertext is persisted. The renderer can replace, but cannot read a saved key. */
final class KeyVault {
    private static final String ALIAS = "lingganji-model-v1";
    private final SharedPreferences prefs;
    // Transient generation prevents an outstanding request from using a new provider.
    private long revision;

    KeyVault(Context context) {
        this(context, "lingganji");
    }

    KeyVault(Context context, String preferencesName) {
        prefs = context.getSharedPreferences(preferencesName, Context.MODE_PRIVATE);
    }

    static final class Model {
        final String base, name, key;

        Model(String base, String name, String key) {
            this.base = base;
            this.name = name;
            this.key = key;
        }

        static boolean local(String base) {
            HttpUrl url = HttpUrl.parse(base);
            return url != null
                    && ("localhost".equals(url.host()) || "127.0.0.1".equals(url.host()));
        }

        String endpoint() {
            return base + "/chat/completions";
        }
    }

    private static SecretKey secret() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        KeyGenerator generator =
                KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(
                new KeyGenParameterSpec.Builder(
                                ALIAS,
                                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .build());
        return generator.generateKey();
    }

    private String encrypt(String key, String base) throws Exception {
        if (key.isEmpty()) return "";
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, secret());
        c.updateAAD(base.getBytes(StandardCharsets.UTF_8));
        byte[] v = c.getIV(), data = c.doFinal(key.getBytes(StandardCharsets.UTF_8));
        byte[] encrypted = Arrays.copyOf(v, v.length + data.length);
        System.arraycopy(data, 0, encrypted, v.length, data.length);
        return Base64.encodeToString(encrypted, Base64.NO_WRAP);
    }

    private String decrypt(String base) throws Exception {
        String text = prefs.getString("secret", "");
        if (text.isEmpty()) return "";
        byte[] bytes = Base64.decode(text, Base64.NO_WRAP);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, secret(), new GCMParameterSpec(128, bytes, 0, 12));
        c.updateAAD(base.getBytes(StandardCharsets.UTF_8));
        return new String(c.doFinal(bytes, 12, bytes.length - 12), StandardCharsets.UTF_8);
    }

    synchronized Model read() throws Exception {
        String base = prefs.getString("base", "");
        return new Model(base, prefs.getString("model", ""), decrypt(base));
    }

    synchronized Model checked(JSONObject form) throws Exception {
        String raw =
                form.optString("base", "")
                        .trim()
                        .replaceAll("/+$", "")
                        .replaceFirst("/chat/completions$", "");
        HttpUrl url = HttpUrl.parse(raw);
        String name = form.optString("model", "").trim();
        if (url == null
                || raw.length() > 1200
                || !url.username().isEmpty()
                || !url.password().isEmpty()
                || url.query() != null
                || url.fragment() != null) throw new IllegalArgumentException("请填写不含密钥和查询参数的接口地址");
        if (!url.isHttps() && !Model.local(raw))
            throw new IllegalArgumentException("请使用 HTTPS 地址，仅本机模型支持 HTTP");
        if (name.isEmpty() || name.length() > 160) throw new IllegalArgumentException("请填写模型名称");
        String base = url.toString().replaceAll("/+$", "");
        String key = form.optString("key", "").trim();
        boolean reuse =
                key.isEmpty()
                        && !form.optBoolean("clearKey")
                        && !prefs.getString("secret", "").isEmpty();
        if (reuse && !base.equals(prefs.getString("base", "")))
            throw new IllegalArgumentException("接口地址已改变，请重新填写密钥或选择无需密钥");
        if (reuse) key = decrypt(base);
        if (key.length() > 4096 || !key.matches("[\\x21-\\x7e]*"))
            throw new IllegalArgumentException("请检查密钥是否含有空格或换行");
        return new Model(base, name, key);
    }

    synchronized void save(Model model, boolean auto) throws Exception {
        String value = encrypt(model.key, model.base);
        revision++;
        if (!prefs.edit()
                .putString("base", model.base)
                .putString("model", model.name)
                .putString("secret", value)
                .putBoolean("autoAi", auto)
                .commit()) throw new IllegalStateException("无法保存设置");
    }

    synchronized void clear() {
        revision++;
        if (!prefs.edit().remove("base").remove("secret").remove("model").remove("autoAi").commit())
            throw new IllegalStateException("无法清除设置");
    }

    synchronized boolean isLocalModel() {
        return Model.local(prefs.getString("base", ""));
    }

    synchronized long revision() {
        return revision;
    }

    synchronized Model read(long expected) throws Exception {
        if (expected != revision) throw new IllegalArgumentException("模型设置已变化，请重新整理");
        return read();
    }

    synchronized boolean isConfigured() {
        return !prefs.getString("base", "").isEmpty();
    }

    boolean isOffline() {
        return prefs.getBoolean("offline", false);
    }

    boolean autoAi() {
        return prefs.getBoolean("autoAi", false);
    }

    boolean reminder() {
        return prefs.getBoolean("reminder", false);
    }

    void offline(boolean v) {
        prefs.edit().putBoolean("offline", v).apply();
    }

    void reminder(boolean v) {
        prefs.edit().putBoolean("reminder", v).apply();
    }

    synchronized JSONObject publicConfig() throws Exception {
        return new JSONObject()
                .put("base", prefs.getString("base", ""))
                .put("model", prefs.getString("model", ""))
                .put("hasKey", !prefs.getString("secret", "").isEmpty())
                .put("autoAi", autoAi())
                .put("offline", isOffline())
                .put("reminder", reminder());
    }
}
