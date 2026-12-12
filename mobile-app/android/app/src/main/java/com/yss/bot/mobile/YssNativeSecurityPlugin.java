package com.yss.bot.mobile;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Bundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.util.Base64;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.util.ArrayList;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Native Android security & speech plugin for YSS Bot Mobile:
 * 1. AndroidKeyStore hardware-backed AES-256-GCM encrypted key storage (FR-02.1 / §5.1).
 * 2. AndroidX BiometricPrompt: BIOMETRIC_STRONG-only for L3 (no passcode fallback),
 *    BIOMETRIC_STRONG | DEVICE_CREDENTIAL for L2/AppLock (MOB-14 / FR-05.2).
 * 3. On-device Android SpeechRecognizer Hold-to-Talk ASR (FR-08 / MOB-08).
 */
@CapacitorPlugin(
    name = "YssNativeSecurity",
    permissions = {
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
    }
)
public class YssNativeSecurityPlugin extends Plugin {

    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "yss_bot_mobile_master_aes_v1";
    private static final String PREFS_NAME = "yss_bot_mobile_keystore_vault_v1";
    private static final String AES_GCM_NOPADDING = "AES/GCM/NoPadding";

    private SpeechRecognizer speechRecognizer;

    private SecretKey getOrCreateMasterKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
        keyStore.load(null);
        if (keyStore.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = keyStore.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        keyGenerator.init(spec);
        return keyGenerator.generateKey();
    }

    private SharedPreferences getVaultPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void secureSet(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || key.isEmpty() || value == null) {
            call.reject("Missing key or value");
            return;
        }
        try {
            SecretKey masterKey = getOrCreateMasterKey();
            Cipher cipher = Cipher.getInstance(AES_GCM_NOPADDING);
            cipher.init(Cipher.ENCRYPT_MODE, masterKey);
            byte[] iv = cipher.getIV();
            byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            String encoded = Base64.encodeToString(iv, Base64.NO_WRAP)
                + ":"
                + Base64.encodeToString(encrypted, Base64.NO_WRAP);
            if (!getVaultPrefs().edit().putString(key, encoded).commit()) { call.reject("Secure storage write failed"); return; }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("AndroidKeyStore encrypt failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void secureGet(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("Missing key");
            return;
        }
        String raw = getVaultPrefs().getString(key, null);
        JSObject ret = new JSObject();
        if (raw == null) {
            ret.put("value", JSObject.NULL);
            call.resolve(ret);
            return;
        }
        try {
            String[] parts = raw.split(":", 2);
            if (parts.length != 2) {
                ret.put("value", JSObject.NULL);
                call.resolve(ret);
                return;
            }
            byte[] iv = Base64.decode(parts[0], Base64.NO_WRAP);
            byte[] ct = Base64.decode(parts[1], Base64.NO_WRAP);
            SecretKey masterKey = getOrCreateMasterKey();
            Cipher cipher = Cipher.getInstance(AES_GCM_NOPADDING);
            cipher.init(Cipher.DECRYPT_MODE, masterKey, new GCMParameterSpec(128, iv));
            byte[] pt = cipher.doFinal(ct);
            ret.put("value", new String(pt, StandardCharsets.UTF_8));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("AndroidKeyStore decrypt failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void secureDelete(PluginCall call) {
        String key = call.getString("key");
        if (key != null && !key.isEmpty()) {
            getVaultPrefs().edit().remove(key).apply();
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void verifyBiometric(PluginCall call) {
        final String title = call.getString("title", "身份核验");
        final String subtitle = call.getString("subtitle", "请验证生物识别身份");
        final boolean allowDevicePasscode = Boolean.TRUE.equals(call.getBoolean("allowDevicePasscode", false));

        FragmentActivity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable");
            return;
        }

        // MOB-14: L3 MUST use BIOMETRIC_STRONG ONLY (no device PIN/pattern/password fallback!).
        final int authenticators = allowDevicePasscode
            ? (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? (BiometricManager.Authenticators.BIOMETRIC_STRONG | BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                : (BiometricManager.Authenticators.BIOMETRIC_WEAK | BiometricManager.Authenticators.DEVICE_CREDENTIAL))
            : BiometricManager.Authenticators.BIOMETRIC_STRONG;

        BiometricManager bm = BiometricManager.from(activity);
        int canAuth = bm.canAuthenticate(authenticators);
        if (canAuth != BiometricManager.BIOMETRIC_SUCCESS) {
            JSObject fail = new JSObject();
            fail.put("verified", false);
            fail.put(
                "reason",
                allowDevicePasscode
                    ? "设备未启用锁屏密码或生物识别，请先在系统安全设置中开启。"
                    : "L3 高权操作要求强生物识别硬件（指纹/3D 人脸），禁止降级为普通设备密码。"
            );
            call.resolve(fail);
            return;
        }

        activity.runOnUiThread(() -> {
            BiometricPrompt prompt = new BiometricPrompt(
                activity,
                ContextCompat.getMainExecutor(activity),
                new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                        byte[] rand = new byte[16];
                        new SecureRandom().nextBytes(rand);
                        StringBuilder hex = new StringBuilder("bio_");
                        for (byte b : rand) {
                            hex.append(String.format("%02x", b));
                        }
                        JSObject ok = new JSObject();
                        ok.put("verified", true);
                        ok.put("attestationId", hex.toString());
                        call.resolve(ok);
                    }

                    @Override
                    public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                        JSObject fail = new JSObject();
                        fail.put("verified", false);
                        fail.put("reason", errString.toString());
                        call.resolve(fail);
                    }

                    @Override
                    public void onAuthenticationFailed() {
                        // BiometricPrompt handles retry UI until success or error/cancel.
                    }
                }
            );

            BiometricPrompt.PromptInfo.Builder builder = new BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .setSubtitle(subtitle)
                .setAllowedAuthenticators(authenticators);
            if (!allowDevicePasscode) {
                builder.setNegativeButtonText("取消");
            }
            prompt.authenticate(builder.build());
        });
    }

    @PluginMethod
    public void startSpeechRecognition(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
            return;
        }
        launchRecognizer(call);
    }

    @PermissionCallback
    private void microphonePermissionCallback(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            launchRecognizer(call);
        } else {
            JSObject err = new JSObject();
            err.put("code", "permission_denied");
            err.put("message", "尚未授予麦克风权限，请在系统应用设置中开启；键盘文字输入不受影响。");
            notifyListeners("speechError", err);
            call.reject("permission_denied");
        }
    }

    private void launchRecognizer(PluginCall call) {
        FragmentActivity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable");
            return;
        }
        activity.runOnUiThread(() -> {
            if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
                JSObject err = new JSObject();
                err.put("code", "unsupported");
                err.put("message", "当前手机未安装系统语音识别服务，请使用键盘输入或系统输入法语音。");
                notifyListeners("speechError", err);
                call.reject("unsupported");
                return;
            }
            destroyRecognizer();
            speechRecognizer = SpeechRecognizer.createSpeechRecognizer(activity);
            speechRecognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) {}
                @Override public void onBeginningOfSpeech() {}
                @Override public void onRmsChanged(float rmsdB) {}
                @Override public void onBufferReceived(byte[] buffer) {}
                @Override public void onEndOfSpeech() {}

                @Override
                public void onError(int error) {
                    JSObject err = new JSObject();
                    err.put("code", error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ? "permission_denied" : "failed");
                    err.put("message", "端侧语音转写未识别到有效语音（code=" + error + "），请重试或使用键盘输入。");
                    notifyListeners("speechError", err);
                }

                @Override
                public void onResults(Bundle results) {
                    ArrayList<String> matches = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (matches != null && !matches.isEmpty()) {
                        JSObject out = new JSObject();
                        out.put("text", matches.get(0));
                        notifyListeners("speechFinal", out);
                    }
                }

                @Override
                public void onPartialResults(Bundle partialResults) {
                    ArrayList<String> matches = partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (matches != null && !matches.isEmpty()) {
                        JSObject out = new JSObject();
                        out.put("text", matches.get(0));
                        notifyListeners("speechPartial", out);
                    }
                }

                @Override public void onEvent(int eventType, Bundle params) {}
            });

            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            speechRecognizer.startListening(intent);
            JSObject ok = new JSObject();
            ok.put("started", true);
            call.resolve(ok);
        });
    }

    @PluginMethod
    public void stopSpeechRecognition(PluginCall call) {
        FragmentActivity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(() -> {
                if (speechRecognizer != null) {
                    speechRecognizer.stopListening();
                }
            });
        }
        call.resolve();
    }

    @PluginMethod
    public void cancelSpeechRecognition(PluginCall call) {
        FragmentActivity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(() -> {
                if (speechRecognizer != null) {
                    speechRecognizer.cancel();
                }
                destroyRecognizer();
            });
        }
        call.resolve();
    }

    private void destroyRecognizer() {
        if (speechRecognizer != null) {
            try {
                speechRecognizer.destroy();
            } catch (Exception ignored) {
            }
            speechRecognizer = null;
        }
    }

    @Override
    protected void handleOnDestroy() {
        destroyRecognizer();
        super.handleOnDestroy();
    }
}
