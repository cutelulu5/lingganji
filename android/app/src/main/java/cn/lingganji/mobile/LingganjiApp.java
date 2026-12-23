package cn.lingganji.mobile;

import android.app.Application;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;

import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import com.chaquo.python.PyObject;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

import java.io.File;
import java.util.Calendar;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

public final class LingganjiApp extends Application {
    static final String TASKS = "library-downloads", REMINDER = "weekly-reflection";
    final ExecutorService actions = Executors.newSingleThreadExecutor();
    final ExecutorService longCalls = Executors.newFixedThreadPool(2);
    final Handler ui = new Handler(Looper.getMainLooper());
    File root;
    Device device;
    private volatile PyObject module;
    volatile Runnable listener;

    @Override
    public void onCreate() {
        super.onCreate();
        root = new File(getNoBackupFilesDir(), "library");
        device = new Device(new KeyVault(this), new MediaStoreLocal(root));
        WebView.setWebContentsDebuggingEnabled(
                (getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE)
                        != 0);
        actions.execute(
                () -> {
                    try {
                        engine();
                        schedulePending();
                    } catch (RuntimeException e) {
                        android.util.Log.e("Lingganji", "Local engine could not start", e);
                    }
                });
    }

    PyObject engine() {
        if (module == null)
            synchronized (this) {
                if (module == null) {
                    if (!Python.isStarted()) {
                        RuntimeAssets.prepare(this);
                        Python.start(new AndroidPlatform(this));
                    }
                    PyObject m = Python.getInstance().getModule("app.main");
                    m.callAttr("initialize", root.getAbsolutePath());
                    module = m;
                }
            }
        return module;
    }

    String call(String op, String args) {
        return engine().callAttr("call", root.getAbsolutePath(), device, op, args).toString();
    }

    void changed() {
        ui.post(
                () -> {
                    if (listener != null) listener.run();
                });
    }

    void schedulePending() {
        scheduleQueue(false);
        scheduleQueue(true);
    }

    void scheduleQueue(boolean local) {
        if (device.isOffline() || (local && !device.isLocalModel())) return;
        if (!engine().callAttr("pending", root.getAbsolutePath(), device, local).toBoolean())
            return;
        WorkManager.getInstance(this)
                .enqueueUniqueWork(
                        local ? "library-on-device" : TASKS,
                        ExistingWorkPolicy.APPEND_OR_REPLACE,
                        work(local));
    }

    static OneTimeWorkRequest work(boolean local) {
        OneTimeWorkRequest.Builder builder =
                new OneTimeWorkRequest.Builder(CollectionWorker.class)
                        .setInputData(new Data.Builder().putBoolean("local", local).build());
        if (!local)
            builder.setConstraints(
                    new Constraints.Builder()
                            .setRequiredNetworkType(NetworkType.CONNECTED)
                            .build());
        return builder.build();
    }

    void reminder(boolean enabled) {
        device.vault.reminder(enabled);
        if (!enabled) {
            WorkManager.getInstance(this).cancelUniqueWork(REMINDER);
            return;
        }
        Calendar next = Calendar.getInstance();
        int toSunday = (Calendar.SUNDAY - next.get(Calendar.DAY_OF_WEEK) + 7) % 7;
        next.add(Calendar.DAY_OF_YEAR, toSunday);
        next.set(Calendar.HOUR_OF_DAY, 20);
        next.set(Calendar.MINUTE, 0);
        next.set(Calendar.SECOND, 0);
        if (next.getTimeInMillis() <= System.currentTimeMillis()) next.add(Calendar.DAY_OF_YEAR, 7);
        PeriodicWorkRequest task =
                new PeriodicWorkRequest.Builder(ReviewWorker.class, 7, TimeUnit.DAYS)
                        .setInitialDelay(
                                next.getTimeInMillis() - System.currentTimeMillis(),
                                TimeUnit.MILLISECONDS)
                        .build();
        WorkManager.getInstance(this)
                .enqueueUniquePeriodicWork(REMINDER, ExistingPeriodicWorkPolicy.UPDATE, task);
    }
}
