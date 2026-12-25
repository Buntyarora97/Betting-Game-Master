import React, { useState, useEffect, useRef } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Animated,
  Dimensions,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { usePathname, useRouter } from "expo-router";
import { useLogin, useRegister, useRequestMpinReset, useResetMpin } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { useColors } from "@/hooks/useColors";
import * as Haptics from "expo-haptics";

const { width } = Dimensions.get("window");

type Mode = "login" | "register";

function AnimatedLight({ color, delay }: { color: string; delay: number }) {
  const scaleAnim = useRef(new Animated.Value(1)).current;
  const opacityAnim = useRef(new Animated.Value(0.7)).current;

  useEffect(() => {
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.delay(delay),
        Animated.parallel([
          Animated.sequence([
            Animated.timing(scaleAnim, { toValue: 1.35, duration: 900, useNativeDriver: true }),
            Animated.timing(scaleAnim, { toValue: 1, duration: 900, useNativeDriver: true }),
          ]),
          Animated.sequence([
            Animated.timing(opacityAnim, { toValue: 1, duration: 900, useNativeDriver: true }),
            Animated.timing(opacityAnim, { toValue: 0.65, duration: 900, useNativeDriver: true }),
          ]),
        ]),
      ])
    );
    pulse.start();
    return () => pulse.stop();
  }, []);

  return (
    <Animated.View
      style={{
        transform: [{ scale: scaleAnim }],
        opacity: opacityAnim,
        width: 30,
        height: 30,
        borderRadius: 15,
        backgroundColor: color,
        shadowColor: color,
        shadowOffset: { width: 0, height: 0 },
        shadowOpacity: 0.9,
        shadowRadius: 14,
        elevation: 8,
      }}
    />
  );
}

export default function AuthScreen() {
  const colors = useColors();
  const router = useRouter();
  const pathname = usePathname();
  const { login } = useAuth();
  const [mode, setMode] = useState<Mode>("login");
  const [mobile, setMobile] = useState("");
  const [mpin, setMpin] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [referralCode, setReferralCode] = useState("");
  const [showMpinRecovery, setShowMpinRecovery] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [recoveryOtp, setRecoveryOtp] = useState("");
  const [recoveryNewMpin, setRecoveryNewMpin] = useState("");
  const [recoveryConfirmMpin, setRecoveryConfirmMpin] = useState("");
  const [recoveryStep, setRecoveryStep] = useState<"request" | "reset">("request");

  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(40)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim, { toValue: 1, duration: 800, useNativeDriver: true }),
      Animated.timing(slideAnim, { toValue: 0, duration: 800, useNativeDriver: true }),
    ]).start();
  }, []);

  const loginMutation = useLogin();
  const registerMutation = useRegister();
  const requestMpinResetMutation = useRequestMpinReset();
  const resetMpinMutation = useResetMpin();

  const isPending =
    loginMutation.isPending ||
    registerMutation.isPending ||
    requestMpinResetMutation.isPending ||
    resetMpinMutation.isPending;

  const handleSubmit = async () => {
    if (!/^\d{10}$/.test(mobile)) {
      Alert.alert("Invalid mobile", "Enter your 10-digit mobile number.");
      return;
    }
    if (!/^\d{6}$/.test(mpin)) {
      Alert.alert("Invalid MPIN", "MPIN must be exactly 6 digits");
      return;
    }
    if (mode === "register" && !name) {
      Alert.alert("Required", "Please enter your name");
      return;
    }
    if (mode === "register" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      Alert.alert("Invalid email", "Enter an email address you can access for MPIN recovery.");
      return;
    }

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    try {
      if (mode === "login") {
        const data = await loginMutation.mutateAsync({ data: { mobile, mpin } });
        const d = data as any;
        await login(d.accessToken, d.refreshToken, d.user);
      } else {
        const data = await registerMutation.mutateAsync({
          data: { mobile, email: email.trim().toLowerCase(), mpin, name, referralCode: referralCode || undefined },
        });
        const d = data as any;
        await login(d.accessToken, d.refreshToken, d.user);
      }
      const isMobileRoute = pathname === "/mobile" || pathname.startsWith("/mobile/");
      router.replace(isMobileRoute ? "/mobile/(tabs)" : "/(tabs)");
    } catch (e: any) {
      const msg = e?.data?.message || e?.message || "Something went wrong";
      Alert.alert("Error", msg);
    }
  };

  const handleRequestMpinOtp = async () => {
    if (!/^\d{10}$/.test(mobile)) {
      Alert.alert("Mobile required", "Enter the 10-digit mobile number registered with your account.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recoveryEmail.trim())) {
      Alert.alert("Invalid email", "Enter the email address registered with your account.");
      return;
    }
    try {
      await requestMpinResetMutation.mutateAsync({
        data: { mobile, email: recoveryEmail.trim().toLowerCase() },
      });
      setRecoveryStep("reset");
      Alert.alert(
        "Check your email",
        "If the mobile number and email match, a code was sent. Check spam too; if no email arrives, contact support.",
      );
    } catch (error: any) {
      Alert.alert("Could not send code", error?.data?.message || error?.message || "Try again later.");
    }
  };

  const handleConfirmMpinReset = async () => {
    if (!/^\d{6}$/.test(recoveryOtp)) {
      Alert.alert("Invalid code", "Enter the 6-digit code from your email.");
      return;
    }
    if (!/^\d{6}$/.test(recoveryNewMpin) || recoveryNewMpin !== recoveryConfirmMpin) {
      Alert.alert("Check your new MPIN", "Enter the same 6-digit MPIN twice.");
      return;
    }
    try {
      await resetMpinMutation.mutateAsync({
        data: {
          mobile,
          email: recoveryEmail.trim().toLowerCase(),
          otp: recoveryOtp,
          newMpin: recoveryNewMpin,
        },
      });
      setMpin("");
      setShowMpinRecovery(false);
      setRecoveryStep("request");
      setRecoveryOtp("");
      setRecoveryNewMpin("");
      setRecoveryConfirmMpin("");
      Alert.alert("MPIN changed", "Log in with your new 6-digit MPIN.");
    } catch (error: any) {
      Alert.alert("MPIN reset failed", error?.data?.message || error?.message || "The code may be invalid or expired.");
    }
  };

  return (
    <LinearGradient
      colors={["#0A0C10", "#0D1018", "#131726"]}
      style={{ flex: 1 }}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Animated.View style={{ opacity: fadeAnim, transform: [{ translateY: slideAnim }] }}>
            {/* Logo area */}
            <View style={styles.logoArea}>
              <View style={styles.lightsContainer}>
                <View style={styles.lightsRow}>
                  <AnimatedLight color="#E53935" delay={0} />
                  <AnimatedLight color="#FBC02D" delay={300} />
                  <AnimatedLight color="#43A047" delay={600} />
                </View>
              </View>
              <Text style={styles.appName}>3 Batti</Text>
              <View style={styles.taglinePill}>
                <Text style={styles.tagline}>Premium Color & Number Game</Text>
              </View>

              {/* Banner stats */}
              <View style={styles.bannerRow}>
                <View style={styles.bannerItem}>
                  <Text style={styles.bannerValue}>4x</Text>
                  <Text style={styles.bannerLabel}>Daily Games</Text>
                </View>
                <View style={styles.bannerDivider} />
                <View style={styles.bannerItem}>
                  <Text style={styles.bannerValue}>9x</Text>
                  <Text style={styles.bannerLabel}>Max Win</Text>
                </View>
                <View style={styles.bannerDivider} />
                <View style={styles.bannerItem}>
                  <Text style={styles.bannerValue}>₹25</Text>
                  <Text style={styles.bannerLabel}>Signup Bonus</Text>
                </View>
              </View>
            </View>

            {/* Card */}
            <View style={styles.card}>
              {/* Mode toggle */}
              <View style={styles.toggle}>
                <TouchableOpacity
                  style={[styles.toggleBtn, mode === "login" && styles.toggleActive]}
                  onPress={() => { setMode("login"); setShowMpinRecovery(false); Haptics.selectionAsync(); }}
                >
                  <Text style={[styles.toggleText, mode === "login" && styles.toggleActiveText]}>Login</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.toggleBtn, mode === "register" && styles.toggleActive]}
                  onPress={() => { setMode("register"); setShowMpinRecovery(false); Haptics.selectionAsync(); }}
                >
                  <Text style={[styles.toggleText, mode === "register" && styles.toggleActiveText]}>Register</Text>
                </TouchableOpacity>
              </View>

              {/* Form */}
              <View style={styles.form}>
                {mode === "register" && (
                  <View style={styles.inputWrapper}>
                    <Text style={styles.inputLabel}>Full Name</Text>
                    <TextInput
                      style={styles.input}
                      placeholder="Enter your name"
                      placeholderTextColor="#4A4E6A"
                      value={name}
                      onChangeText={setName}
                      autoCapitalize="words"
                    />
                  </View>
                )}
                <View style={styles.inputWrapper}>
                  <Text style={styles.inputLabel}>Mobile Number</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="10-digit mobile number"
                    placeholderTextColor="#4A4E6A"
                    value={mobile}
                      onChangeText={(value) => setMobile(value.replace(/\D/g, "").slice(0, 10))}
                    keyboardType="phone-pad"
                    maxLength={10}
                  />
                </View>
                {mode === "register" && (
                  <View style={styles.inputWrapper}>
                    <Text style={styles.inputLabel}>Recovery Email</Text>
                    <TextInput
                      testID="register-email"
                      style={styles.input}
                      placeholder="name@example.com"
                      placeholderTextColor="#4A4E6A"
                      value={email}
                      onChangeText={setEmail}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoComplete="email"
                    />
                  </View>
                )}
                <View style={styles.inputWrapper}>
                  <Text style={styles.inputLabel}>6-digit MPIN</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="••••••"
                    placeholderTextColor="#4A4E6A"
                    value={mpin}
                      onChangeText={(value) => setMpin(value.replace(/\D/g, "").slice(0, 6))}
                    keyboardType="number-pad"
                    maxLength={6}
                    secureTextEntry
                  />
                </View>
                {mode === "register" && (
                  <View style={styles.inputWrapper}>
                    <Text style={styles.inputLabel}>Referral Code (optional)</Text>
                    <TextInput
                      style={styles.input}
                      placeholder="Enter referral code"
                      placeholderTextColor="#4A4E6A"
                      value={referralCode}
                      onChangeText={setReferralCode}
                      autoCapitalize="characters"
                    />
                  </View>
                )}

                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={handleSubmit}
                  disabled={isPending}
                >
                  <LinearGradient
                    colors={isPending ? ["#6B5A1A", "#6B5A1A"] : ["#D4AF37", "#A07820"]}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                    style={styles.submitBtn}
                  >
                    {isPending ? (
                      <ActivityIndicator color="#0A0C10" />
                    ) : (
                      <Text style={styles.submitText}>
                        {mode === "login" ? "Login to Play" : "Create Account"}
                      </Text>
                    )}
                  </LinearGradient>
                </TouchableOpacity>
                {mode === "login" && (
                  <View style={styles.recoverySection}>
                    <TouchableOpacity
                      testID="forgot-mpin"
                      accessibilityRole="button"
                      onPress={() => {
                        setShowMpinRecovery((visible) => !visible);
                        setRecoveryStep("request");
                        setRecoveryOtp("");
                        setRecoveryNewMpin("");
                        setRecoveryConfirmMpin("");
                      }}
                      activeOpacity={0.75}
                    >
                      <Text style={styles.forgotMpinText}>Forgot MPIN?</Text>
                    </TouchableOpacity>
                    {showMpinRecovery && (
                      <View style={styles.recoveryPanel}>
                        <Text style={styles.recoveryTitle}>Reset MPIN with email</Text>
                        <Text style={styles.recoveryNoticeText}>
                          Enter the mobile number above and the email saved on your account. Reset codes expire in 10 minutes. If no email is registered, contact an administrator.
                        </Text>
                        <View style={styles.inputWrapper}>
                          <Text style={styles.inputLabel}>Registered Email</Text>
                          <TextInput
                            testID="recovery-email"
                            style={styles.input}
                            placeholder="name@example.com"
                            placeholderTextColor="#4A4E6A"
                            value={recoveryEmail}
                            onChangeText={setRecoveryEmail}
                            keyboardType="email-address"
                            autoCapitalize="none"
                            autoComplete="email"
                          />
                        </View>
                        {recoveryStep === "reset" && (
                          <>
                            <View style={styles.inputWrapper}>
                              <Text style={styles.inputLabel}>Email Code</Text>
                              <TextInput
                                testID="recovery-otp"
                                style={styles.input}
                                placeholder="6-digit code"
                                placeholderTextColor="#4A4E6A"
                                value={recoveryOtp}
                                onChangeText={(value) => setRecoveryOtp(value.replace(/\D/g, "").slice(0, 6))}
                                keyboardType="number-pad"
                                maxLength={6}
                              />
                            </View>
                            <View style={styles.inputWrapper}>
                              <Text style={styles.inputLabel}>New 6-digit MPIN</Text>
                              <TextInput
                                testID="recovery-new-mpin"
                                style={styles.input}
                                placeholder="••••••"
                                placeholderTextColor="#4A4E6A"
                                value={recoveryNewMpin}
                                onChangeText={(value) => setRecoveryNewMpin(value.replace(/\D/g, "").slice(0, 6))}
                                keyboardType="number-pad"
                                maxLength={6}
                                secureTextEntry
                              />
                            </View>
                            <View style={styles.inputWrapper}>
                              <Text style={styles.inputLabel}>Confirm New MPIN</Text>
                              <TextInput
                                testID="recovery-confirm-mpin"
                                style={styles.input}
                                placeholder="••••••"
                                placeholderTextColor="#4A4E6A"
                                value={recoveryConfirmMpin}
                                onChangeText={(value) => setRecoveryConfirmMpin(value.replace(/\D/g, "").slice(0, 6))}
                                keyboardType="number-pad"
                                maxLength={6}
                                secureTextEntry
                              />
                            </View>
                          </>
                        )}
                        <TouchableOpacity
                          testID={recoveryStep === "request" ? "send-recovery-code" : "submit-mpin-reset"}
                          onPress={recoveryStep === "request" ? handleRequestMpinOtp : handleConfirmMpinReset}
                          disabled={requestMpinResetMutation.isPending || resetMpinMutation.isPending}
                          activeOpacity={0.85}
                        >
                          <LinearGradient
                            colors={["#D4AF37", "#A07820"]}
                            start={{ x: 0, y: 0 }}
                            end={{ x: 1, y: 0 }}
                            style={styles.submitBtn}
                          >
                            {(requestMpinResetMutation.isPending || resetMpinMutation.isPending) ? (
                              <ActivityIndicator color="#0A0C10" />
                            ) : (
                              <Text style={styles.submitText}>
                                {recoveryStep === "request" ? "Send Email Code" : "Reset MPIN"}
                              </Text>
                            )}
                          </LinearGradient>
                        </TouchableOpacity>
                        {recoveryStep === "reset" && (
                          <TouchableOpacity
                            accessibilityRole="button"
                            onPress={() => {
                              setRecoveryStep("request");
                              setRecoveryOtp("");
                              setRecoveryNewMpin("");
                              setRecoveryConfirmMpin("");
                            }}
                          >
                            <Text style={styles.forgotMpinText}>Change email or resend later</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    )}
                  </View>
                )}
              </View>
            </View>

            <Text style={styles.footer}>
              {mode === "register"
                ? "₹25 signup bonus + ₹50 per referral"
                : "Play 4 games daily — 9AM · 1PM · 5PM · 9PM IST"}
            </Text>
          </Animated.View>
        </ScrollView>
      </KeyboardAvoidingView>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flexGrow: 1,
    justifyContent: "center",
    paddingHorizontal: 20,
    paddingVertical: 48,
  },
  logoArea: {
    alignItems: "center",
    marginBottom: 32,
  },
  lightsContainer: {
    width: 120,
    height: 120,
    borderRadius: 60,
    backgroundColor: "rgba(212,175,55,0.06)",
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 16,
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.15)",
  },
  lightsRow: {
    flexDirection: "row",
    gap: 16,
    alignItems: "center",
  },
  appName: {
    fontSize: 46,
    fontWeight: "800",
    color: "#D4AF37",
    fontFamily: "Inter_700Bold",
    letterSpacing: -1,
    textShadowColor: "rgba(212,175,55,0.4)",
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 20,
  },
  taglinePill: {
    backgroundColor: "rgba(212,175,55,0.12)",
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 5,
    marginTop: 8,
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.2)",
  },
  tagline: {
    fontSize: 12,
    color: "#D4AF37",
    fontFamily: "Inter_500Medium",
    letterSpacing: 0.5,
  },
  bannerRow: {
    flexDirection: "row",
    marginTop: 20,
    backgroundColor: "rgba(26,29,40,0.8)",
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.15)",
    width: width - 40,
  },
  bannerItem: {
    flex: 1,
    alignItems: "center",
  },
  bannerValue: {
    fontSize: 22,
    fontFamily: "Inter_700Bold",
    color: "#D4AF37",
  },
  bannerLabel: {
    fontSize: 11,
    color: "#8B8FA8",
    fontFamily: "Inter_400Regular",
    marginTop: 2,
  },
  bannerDivider: {
    width: 1,
    backgroundColor: "rgba(212,175,55,0.15)",
  },
  card: {
    backgroundColor: "#12151E",
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.12)",
    shadowColor: "#D4AF37",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 20,
    elevation: 8,
  },
  toggle: {
    flexDirection: "row",
    backgroundColor: "#1A1D28",
    borderRadius: 12,
    padding: 4,
    marginBottom: 20,
  },
  toggleBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: "center",
    borderRadius: 10,
  },
  toggleActive: {
    backgroundColor: "rgba(212,175,55,0.15)",
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.3)",
  },
  toggleText: {
    fontSize: 14,
    color: "#8B8FA8",
    fontFamily: "Inter_500Medium",
  },
  toggleActiveText: {
    color: "#D4AF37",
    fontFamily: "Inter_600SemiBold",
  },
  form: { gap: 14 },
  inputWrapper: { gap: 6 },
  inputLabel: {
    fontSize: 12,
    color: "#8B8FA8",
    fontFamily: "Inter_500Medium",
    letterSpacing: 0.3,
  },
  input: {
    backgroundColor: "#1A1D28",
    borderWidth: 1,
    borderColor: "#242840",
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 13,
    fontSize: 15,
    color: "#F0EAD6",
    fontFamily: "Inter_400Regular",
  },
  submitBtn: {
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: "center",
    marginTop: 4,
  },
  submitText: {
    fontSize: 16,
    fontWeight: "700",
    color: "#0A0C10",
    fontFamily: "Inter_700Bold",
    letterSpacing: 0.5,
  },
  recoverySection: { alignItems: "center", gap: 10 },
  forgotMpinText: {
    color: "#D4AF37",
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    paddingVertical: 4,
  },
  recoveryPanel: {
    width: "100%",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.25)",
    backgroundColor: "rgba(18,21,30,0.95)",
    padding: 14,
    gap: 12,
  },
  recoveryTitle: {
    color: "#D4AF37",
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    textAlign: "center",
  },
  recoveryNoticeText: {
    color: "#C7C9D4",
    fontSize: 12,
    lineHeight: 18,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
  },
  footer: {
    textAlign: "center",
    marginTop: 20,
    fontSize: 13,
    color: "#8B8FA8",
    fontFamily: "Inter_400Regular",
  },
});
