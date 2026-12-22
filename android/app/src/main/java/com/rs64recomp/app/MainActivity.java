package com.rs64recomp.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.BroadcastReceiver;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.net.wifi.WifiNetworkSpecifier;
import android.net.wifi.p2p.WifiP2pConfig;
import android.net.wifi.p2p.WifiP2pInfo;
import android.net.wifi.p2p.WifiP2pManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.view.Display;
import android.view.WindowInsets;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;

import org.libsdl.app.SDLActivity;

public class MainActivity extends SDLActivity {
    private static final int PICK_ROM = 0x5253;
    private static CountDownLatch sRomLatch;
    private static String sPickedRom;

    // Wi-Fi drivers drop broadcast packets for apps without this lock, and the co-op lobby finds hosts by broadcast.
    private WifiManager.MulticastLock mMulticastLock;

    // On-screen keyboard height as a fraction of the window, read by the game to slide the picture up while typing.
    private static volatile float sImeFraction;

    // Created at each launch and deleted by the game once it shows a menu (rs64::android::startup_reached), so finding it means the last launch died before that.
    private static final String STARTUP_MARKER = "startup_pending";
    private static volatile boolean sLastLaunchFailed;

    // Called from the native thread: the last launch died before its first menu (rs64::android::apply_startup_ladder).
    public static boolean lastLaunchFailed() {
        return sLastLaunchFailed;
    }

    // Where the game writes rs64.log: SDL_AndroidGetExternalStoragePath, or internal storage without it.
    private File dataDir() {
        File dir = getExternalFilesDir(null);
        return dir != null ? dir : getFilesDir();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Before the game starts, while rs64.log is still the failed launch's log.
        final File dir = dataDir();
        final File marker = new File(dir, STARTUP_MARKER);
        final File log = new File(dir, "rs64.log");
        sLastLaunchFailed = marker.exists();
        final boolean failed = marker.exists() && log.exists();
        final Uri saved = failed ? writeLogs(this, new String[] { "last launch", log.getPath() }) : null;
        final String text = failed && saved == null ? logTail(log, 200 << 10) : null;
        try {
            new FileOutputStream(marker).close();
        } catch (java.io.IOException e) {
            // No marker: a failed launch just goes unreported.
        }
        super.onCreate(savedInstanceState);
        if (saved != null || text != null) {
            offerLog(saved, text);
        } else {
            sLogPrompt.countDown();
        }
        // The Discord Social SDK is only in APKs built with its .aar, so it is reached by name.
        try {
            Class.forName("com.discord.socialsdk.DiscordSocialSdkInit").getMethod("setEngineActivity", android.app.Activity.class).invoke(null, this);
        } catch (ReflectiveOperationException e) {
            // Built without the SDK: no Discord status.
        }
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
        if (wifi != null) {
            mMulticastLock = wifi.createMulticastLock("rs64-lobby");
            mMulticastLock.setReferenceCounted(false);
            mMulticastLock.acquire();
        }
        // The window is fullscreen, so the keyboard never resizes it; its height arrives only as an inset (API 30+).
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().getDecorView().setOnApplyWindowInsetsListener((v, insets) -> {
                final int h = v.getHeight();
                final int ime = insets.getInsets(WindowInsets.Type.ime()).bottom;
                sImeFraction = h > 0 ? (float) ime / h : 0.0f;
                return v.onApplyWindowInsets(insets);
            });
        }
    }

    public static float imeFraction() {
        return sImeFraction;
    }

    // The display's desired peak in nits when it shows HDR, else 0.
    @SuppressWarnings("deprecation")
    public static float displayHdr() {
        if (mSingleton == null) {
            return 0.0f;
        }

        Display display = mSingleton.getWindowManager().getDefaultDisplay();

        if (!display.isHdr()) {
            return 0.0f;
        }

        Display.HdrCapabilities caps = display.getHdrCapabilities();
        float peak = (caps != null) ? caps.getDesiredMaxLuminance() : 0.0f;

        return (peak > 0.0f) ? peak : 1000.0f;
    }

    // Co-op over Wi-Fi Direct (API 29+): a host makes a group, a joiner connects to it, and the lobby's LAN search finds the host on the group's network.
    // shortcut: one fixed group name, so two hosts in range collide; give each host its own name if that comes up.
    private static final String P2P_NAME = "DIRECT-RS-RogueSquadron64";
    private static final String P2P_PASS = "rs64coop";
    private static final int P2P_PERMISSION = 0x5254;
    private static final long P2P_RETRY_MS = 10000;
    // A Linux host runs a plain hotspot, which a Wi-Fi Direct connect does not find; past this the joiner also asks for it as an ordinary Wi-Fi network.
    private static final long WIFI_FALLBACK_MS = 6000;
    private ConnectivityManager.NetworkCallback mWifiJoin;
    private boolean mWifiLinked;
    private WifiP2pManager mP2p;
    private WifiP2pManager.Channel mP2pChannel;
    private final Handler mP2pHandler = new Handler(Looper.getMainLooper());
    private int mP2pMode;
    // 0 off or unavailable, 1 connecting, 2 linked.
    private static volatile int sP2pState;

    private final BroadcastReceiver mP2pReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            final WifiP2pInfo info = intent.getParcelableExtra(WifiP2pManager.EXTRA_WIFI_P2P_INFO);
            if (mP2pMode != 0 && !mWifiLinked) {
                sP2pState = (info != null && info.groupFormed) ? 2 : 1;
            }
        }
    };

    // Called from the native thread: 0 off, 1 host, 2 join, 3 joined (keep the link, stop retrying).
    public static void wifiDirect(int mode) {
        final MainActivity activity = (MainActivity) mSingleton;
        if (activity != null) {
            activity.runOnUiThread(() -> activity.p2pSetMode(mode));
        }
    }

    public static int wifiDirectState() {
        return sP2pState;
    }

    private static String p2pPermission() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ? Manifest.permission.NEARBY_WIFI_DEVICES : Manifest.permission.ACCESS_FINE_LOCATION;
    }

    private void p2pSetMode(int mode) {
        if (mode == mP2pMode) {
            return;
        }
        mP2pMode = mode;
        mP2pHandler.removeCallbacksAndMessages(null);
        if (mode == 0 || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            p2pStop();
            return;
        }
        // In session (3) the link stays as it is, and a linked joiner needs no new request.
        if (mode == 3 || (mode == 2 && sP2pState == 2)) {
            return;
        }
        // Connecting while the permission prompt is up, so the joiner's search waits for the answer.
        sP2pState = 1;
        if (checkSelfPermission(p2pPermission()) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { p2pPermission() }, P2P_PERMISSION);
            return;
        }
        p2pStart();
    }

    @SuppressLint("MissingPermission")
    private void p2pStart() {
        if (mP2p == null) {
            mP2p = (WifiP2pManager) getSystemService(WIFI_P2P_SERVICE);
            if (mP2p == null) {
                sP2pState = 0;
                return;
            }
            mP2pChannel = mP2p.initialize(this, getMainLooper(), null);
            final IntentFilter filter = new IntentFilter(WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(mP2pReceiver, filter, RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(mP2pReceiver, filter);
            }
        }
        final int mode = mP2pMode;
        final WifiP2pConfig config = new WifiP2pConfig.Builder().setNetworkName(P2P_NAME).setPassphrase(P2P_PASS).build();
        // A group or connect left over from before makes the next request fail as busy.
        final Runnable request = () -> {
            if (mP2pMode != mode) {
                return;
            }
            if (mode == 1) {
                mP2p.createGroup(mP2pChannel, config, null);
            } else {
                mP2p.connect(mP2pChannel, config, null);
            }
        };
        if (mode == 1) {
            mP2p.removeGroup(mP2pChannel, p2pThen(request));
        } else {
            mP2p.cancelConnect(mP2pChannel, p2pThen(request));
            mP2pHandler.postDelayed(this::p2pRetry, P2P_RETRY_MS);
            mP2pHandler.postDelayed(this::wifiJoin, WIFI_FALLBACK_MS);
        }
    }

    // Android shows its own "connect to DIRECT-RS-..." prompt; the game's sockets then go out on that network.
    private void wifiJoin() {
        if (mP2pMode != 2 || sP2pState == 2 || mWifiJoin != null) {
            return;
        }
        final ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        final WifiNetworkSpecifier spec = new WifiNetworkSpecifier.Builder().setSsid(P2P_NAME).setWpa2Passphrase(P2P_PASS).build();
        final NetworkRequest request = new NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .setNetworkSpecifier(spec)
            .build();
        mWifiJoin = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                cm.bindProcessToNetwork(network);
                mWifiLinked = true;
                sP2pState = 2;
            }

            @Override
            public void onLost(Network network) {
                cm.bindProcessToNetwork(null);
                mWifiLinked = false;
                if (mP2pMode != 0) {
                    sP2pState = 1;
                }
            }

            // Not found, or the player declined the prompt: the Wi-Fi Direct retries carry on.
            @Override
            public void onUnavailable() {
                mWifiJoin = null;
                p2pRetry();
            }
        };
        final ConnectivityManager.NetworkCallback callback = mWifiJoin;
        final Runnable ask = () -> {
            if (mWifiJoin == callback) {
                cm.requestNetwork(request, callback, mP2pHandler);
            }
        };
        if (mP2p == null) {
            ask.run();
            return;
        }
        // Android fails the request's first scan as busy, then waits ~18 s to rescan, unless the Wi-Fi Direct connect and peer search have stopped first.
        mP2p.cancelConnect(mP2pChannel, p2pThen(() -> mP2p.stopPeerDiscovery(mP2pChannel, p2pThen(ask))));
    }

    private void wifiLeave() {
        if (mWifiJoin == null) {
            return;
        }
        final ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        try {
            cm.unregisterNetworkCallback(mWifiJoin);
        } catch (IllegalArgumentException e) {
            // Left before the request went out (it waits on the Wi-Fi Direct cancel).
        }
        cm.bindProcessToNetwork(null);
        mWifiJoin = null;
        mWifiLinked = false;
    }

    // A joiner keeps trying until a host's group is up; paused while the plain Wi-Fi request runs, since a connect in progress fails its scans as busy.
    private void p2pRetry() {
        if (mP2pMode == 2 && sP2pState != 2 && mWifiJoin == null) {
            p2pStart();
        }
    }

    private void p2pStop() {
        sP2pState = 0;
        wifiLeave();
        if (mP2p != null) {
            mP2p.cancelConnect(mP2pChannel, null);
            mP2p.removeGroup(mP2pChannel, null);
        }
    }

    private static WifiP2pManager.ActionListener p2pThen(Runnable next) {
        return new WifiP2pManager.ActionListener() {
            @Override
            public void onSuccess() {
                next.run();
            }

            @Override
            public void onFailure(int reason) {
                next.run();
            }
        };
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode != P2P_PERMISSION) {
            super.onRequestPermissionsResult(requestCode, permissions, grantResults);
            return;
        }
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED && mP2pMode != 0) {
            p2pStart();
        } else {
            sP2pState = 0;
        }
    }

    @Override
    protected void onDestroy() {
        if (mMulticastLock != null && mMulticastLock.isHeld()) {
            mMulticastLock.release();
        }
        mP2pHandler.removeCallbacksAndMessages(null);
        if (mP2p != null) {
            p2pStop();
            unregisterReceiver(mP2pReceiver);
        }
        super.onDestroy();
    }

    @Override
    protected String[] getLibraries() {
        return new String[] { "SDL2", "main" };
    }

    // SDL would allow any orientation for a resizable window; the game is landscape-only (either side).
    @Override
    public void setOrientationBis(int w, int h, boolean resizable, String hint) {
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
    }

    // SAVE LOG: writes the previous and current run's logs into one new file in Downloads/RS64, which any Files app shows.
    public static boolean saveLog(String previousPath, String currentPath) {
        final SDLActivity activity = mSingleton;
        return activity != null && writeLogs(activity, new String[] { "previous run", previousPath, "this run", currentPath }) != null;
    }

    // Held while offerLog's prompt is up, so a game that dies again doesn't take the prompt with it.
    private static final CountDownLatch sLogPrompt = new CountDownLatch(1);

    // Called from the native thread before the game starts: returns once the log prompt, if any, is answered.
    public static void waitLogPrompt() {
        try {
            sLogPrompt.await();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    // A launch that died before its first menu: offers its log, saved in Downloads (saved) or as text when that failed.
    private void offerLog(final Uri saved, final String text) {
        final String where = saved != null ? " Its log is saved in Downloads/RS64." : "";
        new android.app.AlertDialog.Builder(this)
            .setOnDismissListener(d -> sLogPrompt.countDown())
            .setMessage("The game closed before it finished starting." + where + " Send the log to the developers?")
            .setPositiveButton("Share", (d, w) -> {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                if (saved != null) {
                    send.putExtra(Intent.EXTRA_STREAM, saved);
                    send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } else {
                    send.putExtra(Intent.EXTRA_TEXT, text);
                }
                startActivity(Intent.createChooser(send, "Share log"));
            })
            .setNegativeButton("Not now", null)
            .show();
    }

    // The file's last max bytes, or null if it can't be read. A share's text has to stay well under the 1 MB Binder limit.
    private static String logTail(File file, int max) {
        try (java.io.RandomAccessFile f = new java.io.RandomAccessFile(file, "r")) {
            final long start = Math.max(0, f.length() - max);
            final byte[] buf = new byte[(int) (f.length() - start)];
            f.seek(start);
            f.readFully(buf);
            return new String(buf, StandardCharsets.UTF_8);
        } catch (java.io.IOException e) {
            return null;
        }
    }

    // Writes the logs, given as heading, path pairs, into one new file in Downloads/RS64. Null on failure.
    // shortcut: Android 9 has no MediaStore.Downloads and would need the storage permission, so it reports a failure there.
    private static Uri writeLogs(Context context, String[] parts) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return null;
        }
        final String name = "rs64-log-" + new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date()) + ".txt";
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/RS64");
        ContentResolver resolver = context.getContentResolver();
        Uri uri;
        // Throws while shared storage is unmounted ("Volume external_primary not found").
        try {
            uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        } catch (Exception e) {
            return null;
        }
        if (uri == null) {
            return null;
        }
        try (OutputStream out = resolver.openOutputStream(uri)) {
            for (int i = 0; i + 1 < parts.length; i += 2) {
                appendLog(out, parts[i], parts[i + 1]);
            }
            return uri;
        } catch (Exception e) {
            resolver.delete(uri, null, null);
            return null;
        }
    }

    private static void appendLog(OutputStream out, String heading, String path) throws java.io.IOException {
        File file = new File(path);
        if (!file.exists()) {
            return;
        }
        out.write(("===== " + heading + " =====\n").getBytes(StandardCharsets.UTF_8));
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
            }
        }
        out.write('\n');
    }

    // Called from the native thread: opens the system file picker and blocks until it closes.
    // Returns the path of a private copy of the chosen file, or null if the player cancelled.
    public static String pickRom() {
        final SDLActivity activity = mSingleton;
        if (activity == null) {
            return null;
        }
        final CountDownLatch latch = new CountDownLatch(1);
        sRomLatch = latch;
        sPickedRom = null;
        activity.runOnUiThread(() -> {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            activity.startActivityForResult(intent, PICK_ROM);
        });
        try {
            latch.await();
        } catch (InterruptedException e) {
            return null;
        }
        return sPickedRom;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != PICK_ROM) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        final CountDownLatch latch = sRomLatch;
        final Uri uri = (resultCode == RESULT_OK && data != null) ? data.getData() : null;
        if (uri == null) {
            latch.countDown();
            return;
        }
        // Copy off the UI thread; the native side validates the copy and imports it.
        new Thread(() -> {
            File dst = new File(getCacheDir(), "picked_rom.z64");
            try (InputStream in = getContentResolver().openInputStream(uri); OutputStream out = new FileOutputStream(dst)) {
                byte[] buf = new byte[1 << 16];
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                }
                sPickedRom = dst.getAbsolutePath();
            } catch (Exception e) {
                sPickedRom = null;
            }
            latch.countDown();
        }).start();
    }
}
