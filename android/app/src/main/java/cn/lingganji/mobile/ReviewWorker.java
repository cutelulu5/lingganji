package cn.lingganji.mobile;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONObject;

public final class ReviewWorker extends Worker {
    public ReviewWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @Override
    public @NonNull Result doWork() {
        LingganjiApp app = (LingganjiApp) getApplicationContext();
        if (!app.device.vault.reminder()
                || Build.VERSION.SDK_INT >= 33
                        && app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                                != PackageManager.PERMISSION_GRANTED) return Result.success();
        try {
            JSONObject report =
                    new JSONObject(app.call("review", "{\"days\":7}")).getJSONObject("data");
            int total = report.getInt("article_count");
            if (total == 0) return Result.success();
            NotificationManager nm = app.getSystemService(NotificationManager.class);
            nm.createNotificationChannel(
                    new NotificationChannel(
                            "weekly", "每周回顾", NotificationManager.IMPORTANCE_DEFAULT));
            PendingIntent open =
                    PendingIntent.getActivity(
                            app,
                            15,
                            new Intent(app, MainActivity.class).setAction("cn.lingganji.REVIEW"),
                            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            Notification n =
                    new Notification.Builder(app, "weekly")
                            .setSmallIcon(R.drawable.ic_notify)
                            .setContentTitle("本周的灵感回顾")
                            .setContentText("收下了 " + total + " 篇内容，看看它们之间的联系")
                            .setContentIntent(open)
                            .setAutoCancel(true)
                            .setVisibility(Notification.VISIBILITY_PRIVATE)
                            .build();
            nm.notify(15, n);
            return Result.success();
        } catch (Exception e) {
            return Result.failure();
        }
    }
}
