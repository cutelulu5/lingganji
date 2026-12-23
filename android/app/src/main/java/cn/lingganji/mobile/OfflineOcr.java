package cn.lingganji.mobile;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;

import com.googlecode.tesseract.android.TessBaseAPI;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.*;
import java.util.regex.Pattern;

/** Local OCR on explicit user action. The original image is never modified or sent. */
final class OfflineOcr {
    private static final Pattern HAN_SPACE =
            Pattern.compile("(?<=[\\p{IsHan}，。！？、：；《》“”【】（）])\\h+(?=[\\p{IsHan}，。！？、：；《》“”【】（）])");

    private static void language(Context context, File dir, String name, long length)
            throws IOException {
        File destination = new File(dir, name);
        if (destination.isFile() && destination.length() == length) return;
        File temp = File.createTempFile("lang-", ".tmp", dir);
        try {
            try (InputStream in = context.getAssets().open("ocr/" + name);
                    OutputStream out = new BufferedOutputStream(new FileOutputStream(temp))) {
                MediaStoreLocal.copy(in, out, length);
            }
            if (temp.length() != length || !temp.renameTo(destination)) throw new IOException();
        } finally {
            if (temp.exists()) temp.delete();
        }
    }

    private static Bitmap bitmap(File file) {
        // Also bound images restored from a ZIP, which may not have been encoded by us.
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(file.getAbsolutePath(), options);
        if (options.outWidth < 16 || options.outHeight < 16) return null;
        options.inSampleSize = 1;
        while (Math.max(options.outWidth, options.outHeight) / options.inSampleSize > 3200
                || (long) options.outWidth
                                * options.outHeight
                                / (options.inSampleSize * options.inSampleSize)
                        > 5000000) options.inSampleSize *= 2;
        options.inJustDecodeBounds = false;
        options.inPreferredConfig = Bitmap.Config.ARGB_8888;
        return BitmapFactory.decodeFile(file.getAbsolutePath(), options);
    }

    static synchronized JSONObject read(Context context, MediaStoreLocal media, JSONArray names)
            throws Exception {
        if (names.length() < 1 || names.length() > 12)
            throw new IllegalArgumentException("请选择 1 至 12 张图片");
        File root = new File(context.getNoBackupFilesDir(), "ocr-8741641");
        File dir = new File(root, "tessdata");
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new IOException();
        language(context, dir, "chi_sim.traineddata", 2469156);
        language(context, dir, "eng.traineddata", 4113088);
        TessBaseAPI tess = new TessBaseAPI();
        try {
            if (!tess.init(root.getAbsolutePath(), "chi_sim+eng", TessBaseAPI.OEM_LSTM_ONLY))
                throw new IOException();
            tess.setPageSegMode(TessBaseAPI.PageSegMode.PSM_SINGLE_COLUMN);
            StringBuilder result = new StringBuilder();
            int pages = 0;
            for (int i = 0; i < names.length(); i++) {
                String name = names.optString(i, "");
                if (!MediaStoreLocal.NAME.matcher(name).matches()) continue;
                Bitmap value = bitmap(new File(media.dir, name));
                if (value == null) continue;
                try {
                    tess.setImage(value);
                    String raw = tess.getUTF8Text();
                    if (raw == null || raw.trim().isEmpty()) continue;
                    String text =
                            HAN_SPACE
                                    .matcher(raw)
                                    .replaceAll("")
                                    .trim()
                                    .replaceFirst("^[0-2]?\\d[:：]\\d{2}[\\hA-Za-z0-9.%🔋]+\\R+", "")
                                    .replaceAll("(?m)^[\\h>»‹›|_=«•·]{1,5}$", "")
                                    .replaceAll("\\h{3,}", " ")
                                    .replaceAll("(?:\\r?\\n){3,}", "\n\n")
                                    .trim();
                    if (text.isEmpty()) continue;
                    if (result.length() > 0) result.append("\n\n");
                    result.append(text);
                    pages++;
                } finally {
                    tess.clear();
                    value.recycle();
                }
            }
            if (pages == 0) throw new IllegalArgumentException("没有识别到文字，可尝试更清晰的截图");
            return new JSONObject().put("text", result.toString()).put("pages", pages);
        } finally {
            tess.recycle();
        }
    }
}
