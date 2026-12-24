package de.abdruckatelier.mobil;

import android.Manifest;
import android.app.Dialog;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.provider.Settings;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * Custom Capacitor MainActivity for AbdruckMobil.
 * 1. Keeps Firebase Google signInWithPopup inside an in-app WebView Dialog (onCreateWindow)
 *    so sessionStorage and window.opener stay intact and never bounce to an external browser.
 * 2. Ensures Android runtime CAMERA permission is granted and forwards WebView getUserMedia requests.
 * 3. Exposes native AbdruckAndroidUpdater JS bridge to check GitHub Release manifests without CORS,
 *    download updated APKs with progress + SHA-256 verification, and open Android's native installer.
 */
public class MainActivity extends BridgeActivity {
    private static final int CAMERA_PERMISSION_REQUEST_CODE = 2048;
    private PermissionRequest pendingWebViewPermissionRequest;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            WebSettings settings = webView.getSettings();

            // Clean Android WebView marker so Google OAuth does not block login with disallowed_useragent
            String ua = settings.getUserAgentString();
            if (ua != null) {
                String cleanUa = ua
                        .replace("; wv)", ")")
                        .replace("; wv", "")
                        .replaceAll("Version/[0-9.]+\\s*", "");
                settings.setUserAgentString(cleanUa);
            }

            // Enable in-app popup windows and third-party cookies for Firebase signInWithPopup
            settings.setDomStorageEnabled(true);
            settings.setJavaScriptCanOpenWindowsAutomatically(true);
            settings.setSupportMultipleWindows(true);

            CookieManager cookieManager = CookieManager.getInstance();
            cookieManager.setAcceptCookie(true);
            cookieManager.setAcceptThirdPartyCookies(webView, true);

            webView.addJavascriptInterface(new AndroidUpdaterBridge(), "AbdruckAndroidUpdater");

            webView.setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
                @Override
                public boolean onCreateWindow(
                        WebView view,
                        boolean isDialog,
                        boolean isUserGesture,
                        Message resultMsg
                ) {
                    if (resultMsg == null || !(resultMsg.obj instanceof WebView.WebViewTransport)) {
                        return false;
                    }

                    final Dialog popupDialog = new Dialog(
                            MainActivity.this,
                            android.R.style.Theme_DeviceDefault_Light_NoActionBar_Fullscreen
                    );
                    final WebView popupWebView = new WebView(MainActivity.this);
                    WebSettings ps = popupWebView.getSettings();
                    ps.setJavaScriptEnabled(true);
                    ps.setDomStorageEnabled(true);
                    ps.setJavaScriptCanOpenWindowsAutomatically(true);
                    ps.setSupportMultipleWindows(false);

                    String mainUa = view.getSettings().getUserAgentString();
                    if (mainUa != null && !mainUa.isEmpty()) {
                        ps.setUserAgentString(mainUa);
                    }

                    CookieManager cm = CookieManager.getInstance();
                    cm.setAcceptCookie(true);
                    cm.setAcceptThirdPartyCookies(popupWebView, true);

                    popupWebView.setWebViewClient(new WebViewClient() {
                        @Override
                        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                            Uri uri = request != null ? request.getUrl() : null;
                            String scheme = uri != null ? uri.getScheme() : null;
                            if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                                return false;
                            }
                            return true;
                        }
                    });

                    popupWebView.setWebChromeClient(new WebChromeClient() {
                        @Override
                        public void onCloseWindow(WebView window) {
                            runOnUiThread(() -> {
                                try {
                                    if (popupDialog.isShowing()) {
                                        popupDialog.dismiss();
                                    }
                                } catch (Exception ignored) {
                                }
                            });
                        }
                    });

                    popupDialog.setContentView(
                            popupWebView,
                            new ViewGroup.LayoutParams(
                                    ViewGroup.LayoutParams.MATCH_PARENT,
                                    ViewGroup.LayoutParams.MATCH_PARENT
                            )
                    );
                    popupDialog.setCancelable(true);
                    popupDialog.setOnDismissListener(d -> {
                        try {
                            CookieManager.getInstance().flush();
                            popupWebView.stopLoading();
                            popupWebView.loadUrl("about:blank");
                            popupWebView.destroy();
                        } catch (Exception ignored) {
                        }
                    });
                    popupDialog.show();

                    WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                    transport.setWebView(popupWebView);
                    resultMsg.sendToTarget();
                    return true;
                }

                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    runOnUiThread(() -> {
                        boolean asksForCamera = false;
                        for (String resource : request.getResources()) {
                            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                                asksForCamera = true;
                                break;
                            }
                        }

                        if (!asksForCamera) {
                            request.deny();
                            return;
                        }

                        if (ContextCompat.checkSelfPermission(
                                MainActivity.this,
                                Manifest.permission.CAMERA
                        ) == PackageManager.PERMISSION_GRANTED) {
                            request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                        } else {
                            pendingWebViewPermissionRequest = request;
                            ActivityCompat.requestPermissions(
                                    MainActivity.this,
                                    new String[]{Manifest.permission.CAMERA},
                                    CAMERA_PERMISSION_REQUEST_CODE
                            );
                        }
                    });
                }
            });
        }
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode,
            @NonNull String[] permissions,
            @NonNull int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == CAMERA_PERMISSION_REQUEST_CODE && pendingWebViewPermissionRequest != null) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (granted) {
                pendingWebViewPermissionRequest.grant(
                        new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE}
                );
            } else {
                pendingWebViewPermissionRequest.deny();
            }
            pendingWebViewPermissionRequest = null;
        }
    }

    private boolean isAllowedGitHubUrl(String rawUrl) {
        try {
            URL u = new URL(rawUrl);
            if (!"https".equalsIgnoreCase(u.getProtocol())) return false;
            String host = u.getHost().toLowerCase(Locale.ROOT);
            return host.equals("github.com")
                    || host.equals("api.github.com")
                    || host.endsWith(".githubusercontent.com")
                    || host.equals("objects.githubusercontent.com");
        } catch (Exception e) {
            return false;
        }
    }

    private HttpURLConnection openConnectionFollowingRedirects(String initialUrl, int timeoutMs) throws Exception {
        String currentUrl = initialUrl;
        for (int hop = 0; hop < 7; hop++) {
            if (!isAllowedGitHubUrl(currentUrl)) {
                throw new SecurityException("Nicht freigegebene Update-Adresse.");
            }
            URL url = new URL(currentUrl);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestProperty("User-Agent", "AbdruckMobil-Android-Updater");
            conn.setRequestProperty("Cache-Control", "no-cache");

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new IllegalStateException("Weiterleitung ohne Zieladresse.");
                }
                currentUrl = new URL(url, location).toString();
                continue;
            }
            return conn;
        }
        throw new IllegalStateException("Zu viele Weiterleitungen beim Update-Abruf.");
    }

    private void emitUpdateEvent(String phase, int progress, String message) {
        if (bridge == null || bridge.getWebView() == null) return;
        try {
            JSONObject obj = new JSONObject();
            obj.put("phase", phase);
            obj.put("progress", progress);
            obj.put("message", message);
            final String jsArg = JSONObject.quote(obj.toString());
            runOnUiThread(() -> {
                if (bridge != null && bridge.getWebView() != null) {
                    bridge.getWebView().evaluateJavascript(
                            "window.__abdruckAndroidUpdateEvent && window.__abdruckAndroidUpdateEvent(" + jsArg + ");",
                            null
                    );
                }
            });
        } catch (Exception ignored) {
        }
    }

    private static String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b));
        }
        return sb.toString();
    }

    private class AndroidUpdaterBridge {
        @JavascriptInterface
        public int getNativeVersionCode() {
            try {
                PackageInfo pInfo = getPackageManager().getPackageInfo(getPackageName(), 0);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    return (int) pInfo.getLongVersionCode();
                }
                //noinspection deprecation
                return pInfo.versionCode;
            } catch (Exception e) {
                return 0;
            }
        }

        @JavascriptInterface
        public String getNativeVersionName() {
            try {
                PackageInfo pInfo = getPackageManager().getPackageInfo(getPackageName(), 0);
                return pInfo.versionName != null ? pInfo.versionName : "1.0.0";
            } catch (Exception e) {
                return "1.0.0";
            }
        }

        @JavascriptInterface
        public String fetchManifestJson(String manifestUrl) {
            HttpURLConnection conn = null;
            try {
                conn = openConnectionFollowingRedirects(manifestUrl, 12000);
                if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) {
                    return "";
                }
                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[4096];
                    int read;
                    int total = 0;
                    while ((read = in.read(buffer)) != -1) {
                        total += read;
                        if (total > 262144) break;
                        out.write(buffer, 0, read);
                    }
                    return out.toString(StandardCharsets.UTF_8.name());
                }
            } catch (Exception e) {
                return "";
            } finally {
                if (conn != null) conn.disconnect();
            }
        }

        @JavascriptInterface
        public void downloadAndInstallApk(
                final String downloadUrl,
                final String fileName,
                final String expectedSha256
        ) {
            new Thread(() -> {
                HttpURLConnection conn = null;
                File apkFile = null;
                try {
                    emitUpdateEvent("downloading", 1, "Neue APK wird heruntergeladen…");
                    conn = openConnectionFollowingRedirects(downloadUrl, 30000);
                    int status = conn.getResponseCode();
                    if (status < 200 || status >= 300) {
                        throw new IllegalStateException("APK-Download fehlgeschlagen (HTTP " + status + ").");
                    }

                    long totalLength = conn.getContentLengthLong();
                    String safeName = (fileName != null && !fileName.trim().isEmpty())
                            ? fileName.replaceAll("[^a-zA-Z0-9._-]", "_")
                            : "AbdruckMobil-Android-Update.apk";
                    if (!safeName.toLowerCase(Locale.ROOT).endsWith(".apk")) {
                        safeName = safeName + ".apk";
                    }

                    apkFile = new File(getCacheDir(), safeName);
                    if (apkFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        apkFile.delete();
                    }

                    MessageDigest digest = MessageDigest.getInstance("SHA-256");
                    long received = 0;
                    int lastPct = -1;

                    try (InputStream in = new BufferedInputStream(conn.getInputStream());
                         FileOutputStream fos = new FileOutputStream(apkFile)) {
                        byte[] buf = new byte[16384];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            fos.write(buf, 0, n);
                            digest.update(buf, 0, n);
                            received += n;
                            if (totalLength > 0) {
                                int pct = (int) Math.min(99, (received * 100) / totalLength);
                                if (pct != lastPct) {
                                    lastPct = pct;
                                    emitUpdateEvent("downloading", pct, "APK wird geladen… " + pct + " %");
                                }
                            }
                        }
                        fos.flush();
                    }

                    String actualHash = bytesToHex(digest.digest());
                    if (expectedSha256 != null
                            && expectedSha256.trim().length() == 64
                            && !actualHash.equalsIgnoreCase(expectedSha256.trim())) {
                        //noinspection ResultOfMethodCallIgnored
                        apkFile.delete();
                        throw new SecurityException("Prüfsumme der APK-Datei stimmt nicht überein.");
                    }

                    final File finalApk = apkFile;
                    runOnUiThread(() -> {
                        try {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                                    && !getPackageManager().canRequestPackageInstalls()) {
                                emitUpdateEvent(
                                        "available",
                                        100,
                                        "Bitte erlauben Sie einmalig „Aus dieser Quelle installieren“ für AbdruckMobil und tippen Sie danach erneut auf Update installieren."
                                );
                                Intent permIntent = new Intent(
                                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                        Uri.parse("package:" + getPackageName())
                                );
                                permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                                startActivity(permIntent);
                                return;
                            }

                            Uri contentUri = FileProvider.getUriForFile(
                                    MainActivity.this,
                                    getPackageName() + ".fileprovider",
                                    finalApk
                            );

                            Intent installIntent = new Intent(Intent.ACTION_VIEW);
                            installIntent.setDataAndType(
                                    contentUri,
                                    "application/vnd.android.package-archive"
                            );
                            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(installIntent);

                            emitUpdateEvent(
                                    "installing",
                                    100,
                                    "Android-Installer geöffnet – bitte „Aktualisieren“ bestätigen."
                            );
                        } catch (Exception installErr) {
                            emitUpdateEvent(
                                    "error",
                                    0,
                                    "Android-Installer konnte nicht geöffnet werden: " + installErr.getMessage()
                            );
                        }
                    });
                } catch (Exception err) {
                    if (apkFile != null && apkFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        apkFile.delete();
                    }
                    emitUpdateEvent(
                            "error",
                            0,
                            err.getMessage() != null ? err.getMessage() : "Update-Download fehlgeschlagen."
                    );
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }).start();
        }
    }
}
