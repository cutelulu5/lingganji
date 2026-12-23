package cn.lingganji.mobile;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.PorterDuff;
import android.net.Uri;
import android.util.Base64;

import androidx.exifinterface.media.ExifInterface;

import java.io.*;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.regex.Pattern;

/** All stored photos are resized JPEGs without original names, EXIF or GPS. */
final class MediaStoreLocal {
    static final Pattern NAME = Pattern.compile("[a-f0-9]{64}\\.jpg");
    final File dir;

    MediaStoreLocal(File root) {
        dir = new File(root, "media");
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory())
            throw new IllegalStateException("存储空间不可用");
    }

    static byte[] read(InputStream input, int limit) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        copy(input, out, limit);
        return out.toByteArray();
    }

    static void copy(InputStream in, OutputStream out, long limit) throws IOException {
        byte[] buf = new byte[32768];
        long total = 0;
        int n;
        while ((n = in.read(buf)) != -1) {
            if ((total += n) > limit) throw new IOException("文件过大");
            out.write(buf, 0, n);
        }
    }

    String fromUri(Context context, Uri uri) throws Exception {
        if (uri == null || !"content".equals(uri.getScheme())) throw new IOException("图片不可访问");
        try (InputStream stream = context.getContentResolver().openInputStream(uri)) {
            if (stream == null) throw new IOException("无法读取图片");
            return store(read(stream, 24 * 1024 * 1024));
        }
    }

    synchronized String store(byte[] bytes) throws Exception {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        if (options.outWidth < 16
                || options.outHeight < 16
                || options.outWidth > 32000
                || options.outHeight > 32000) throw new IOException("图片格式或尺寸不支持");
        options.inSampleSize = 1;
        while (Math.max(options.outWidth, options.outHeight) / options.inSampleSize > 3200
                || (long) options.outWidth
                                * options.outHeight
                                / (options.inSampleSize * options.inSampleSize)
                        > 5000000) options.inSampleSize *= 2;
        options.inJustDecodeBounds = false;
        options.inMutable = true;
        Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        if (bitmap == null) throw new IOException("无法解码图片");
        // JPEG discards alpha. Give transparent screenshots, text and diagrams
        // a paper background before flattening, so black text remains legible.
        if (bitmap.hasAlpha()) {
            new Canvas(bitmap).drawColor(Color.WHITE, PorterDuff.Mode.DST_OVER);
            bitmap.setHasAlpha(false);
        }
        int orientation = 1;
        try {
            orientation =
                    new ExifInterface(new ByteArrayInputStream(bytes))
                            .getAttributeInt(ExifInterface.TAG_ORIENTATION, 1);
        } catch (IOException ignored) {
        }
        Matrix matrix = new Matrix();
        switch (orientation) {
            case 2 -> matrix.setScale(-1, 1);
            case 3 -> matrix.setRotate(180);
            case 4 -> matrix.setScale(1, -1);
            case 5 -> {
                matrix.setRotate(90);
                matrix.postScale(-1, 1);
            }
            case 6 -> matrix.setRotate(90);
            case 7 -> {
                matrix.setRotate(-90);
                matrix.postScale(-1, 1);
            }
            case 8 -> matrix.setRotate(-90);
        }
        if (!matrix.isIdentity()) {
            Bitmap rotated =
                    Bitmap.createBitmap(
                            bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), matrix, true);
            if (bitmap != rotated) bitmap.recycle();
            bitmap = rotated;
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        boolean compressed = bitmap.compress(Bitmap.CompressFormat.JPEG, 89, out);
        bitmap.recycle();
        if (!compressed || out.size() == 0) throw new IOException("保存图片失败");
        byte[] jpeg = out.toByteArray();
        StringBuilder name = new StringBuilder();
        for (byte value : MessageDigest.getInstance("SHA-256").digest(jpeg))
            name.append(String.format(Locale.ROOT, "%02x", value & 255));
        name.append(".jpg");
        File target = new File(dir, name.toString());
        if (!target.exists()) {
            File temp = File.createTempFile("img-", ".part", dir);
            try {
                Files.write(temp.toPath(), jpeg);
                if (!temp.renameTo(target)) throw new IOException("保存图片失败");
            } finally {
                if (temp.exists()) temp.delete();
            }
        }
        return name.toString();
    }

    String asData(String name) throws IOException {
        if (!NAME.matcher(name).matches()) throw new IOException("图片已失效");
        try (InputStream in = new FileInputStream(new File(dir, name))) {
            return "data:image/jpeg;base64,"
                    + Base64.encodeToString(read(in, 5 * 1024 * 1024), Base64.NO_WRAP);
        }
    }
}
