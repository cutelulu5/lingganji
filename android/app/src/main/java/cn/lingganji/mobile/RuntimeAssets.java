package cn.lingganji.mobile;

import android.content.Context;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.util.Enumeration;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * Chaquopy caches files needed to bootstrap CPython. A power loss during first launch may leave a
 * cached file truncated even if its preferences were saved. Validate the extracted copies before
 * starting native code. Chaquopy restores missing entries from the APK itself, with no network or
 * access to the library.
 */
final class RuntimeAssets {
    private static final String PREFIX = "assets/chaquopy/";

    private RuntimeAssets() {}

    static void prepare(Context app) {
        File dir = new File(app.getFilesDir(), "chaquopy");
        if (!dir.isDirectory()) return;
        try {
            discardBrokenCopies(dir, new File(app.getApplicationInfo().sourceDir));
        } catch (IOException e) {
            throw new IllegalStateException("无法检查运行资源，请检查手机存储空间", e);
        }
    }

    static int discardBrokenCopies(File dir, File apk) throws IOException {
        String parent = dir.getCanonicalPath() + File.separator;
        byte[] buffer = new byte[64 * 1024];
        int count = 0;
        try (ZipFile source = new ZipFile(apk)) {
            Enumeration<? extends ZipEntry> entries = source.entries();
            while (entries.hasMoreElements()) {
                ZipEntry item = entries.nextElement();
                String path = item.getName();
                if (item.isDirectory() || !path.startsWith(PREFIX)) continue;
                String name = path.substring(PREFIX.length());
                if (!name.endsWith(".imy") && !name.endsWith(".so") && !name.equals("cacert.pem"))
                    continue;
                File copy = new File(dir, name);
                if (!copy.isFile() || !copy.getCanonicalPath().startsWith(parent)) continue;
                if (copy.length() == item.getSize() && crc(copy, buffer) == item.getCrc()) continue;
                Files.delete(copy.toPath());
                count++;
            }
        }
        return count;
    }

    private static long crc(File copy, byte[] buffer) throws IOException {
        CRC32 value = new CRC32();
        try (InputStream in = new FileInputStream(copy)) {
            int n;
            while ((n = in.read(buffer)) != -1) value.update(buffer, 0, n);
        }
        return value.getValue();
    }
}
