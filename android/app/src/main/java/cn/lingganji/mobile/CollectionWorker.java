package cn.lingganji.mobile;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

public final class CollectionWorker extends Worker {
    public CollectionWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @Override
    public @NonNull Result doWork() {
        LingganjiApp app = (LingganjiApp) getApplicationContext();
        try {
            boolean local = getInputData().getBoolean("local", false);
            long start = android.os.SystemClock.elapsedRealtime();
            while (!isStopped() && !app.device.isOffline()) {
                boolean more =
                        app.engine()
                                .callAttr("step", app.root.getAbsolutePath(), app.device, local)
                                .toBoolean();
                if (!more) break;
                app.changed();
                // A completed download can make an on-device summary eligible.
                if (!local) app.scheduleQueue(true);
                if (android.os.SystemClock.elapsedRealtime() - start > 300000) {
                    app.scheduleQueue(local);
                    break;
                }
            }
            return Result.success();
        } catch (RuntimeException e) {
            android.util.Log.w("Lingganji", "Retrying local processing");
            return getRunAttemptCount() < 3 ? Result.retry() : Result.failure();
        }
    }
}
