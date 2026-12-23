import React, { useMemo, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  TextInput,
  Alert,
  ActivityIndicator,
  Platform,
  Linking,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import QRCode from "react-native-qrcode-svg";
import * as IntentLauncher from "expo-intent-launcher";
import { FontAwesome5 } from "@expo/vector-icons";
import {
  useGetWallet,
  useGetTransactions,
  useCreateDepositRequest,
  useCreateWithdrawalRequest,
  useGetUpiDetails,
  useGetPaymentLimits,
} from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import * as Haptics from "expo-haptics";
import { format } from "date-fns";

type TabType = "overview" | "deposit" | "withdraw";
type UpiProvider = "paytm" | "googlePay" | "bharatPe" | "other";
const MAX_DEPOSIT_AMOUNT = 99_999_999.99;
const WITHDRAWAL_FEE_RATE_PERCENT = 3;
const UPI_PROVIDERS: {
  id: UpiProvider;
  name: string;
  color: string;
  packageName?: string;
}[] = [
  { id: "paytm", name: "Paytm", color: "#002970", packageName: "net.one97.paytm" },
  { id: "googlePay", name: "Google Pay", color: "#4285F4", packageName: "com.google.android.apps.nbu.paisa.user" },
  { id: "bharatPe", name: "BharatPe", color: "#5D3FD3", packageName: "com.postpe.app" },
  { id: "other", name: "Other UPI", color: "#D4AF37" },
];

function createPaymentReference() {
  const randomPart = Math.random().toString(36).slice(2, 10).toUpperCase().padEnd(8, "0");
  return `3B${Date.now().toString(36).toUpperCase()}${randomPart}`;
}

function createUpiPaymentUri(
  upiId: string,
  displayName: string,
  amount: number,
  reference: string,
) {
  const params = new URLSearchParams({
    pa: upiId,
    pn: displayName,
    am: amount.toFixed(2),
    cu: "INR",
    tn: `3 Batti deposit ${reference}`,
    tr: reference,
  });

  return `upi://pay?${params.toString()}`;
}

const TX_ICONS: Record<string, string> = {
  deposit: "↑",
  withdrawal: "↓",
  bet: "→",
  win: "★",
  referral: "♦",
  bonus: "✦",
  wallet_adjustment: "↔",
};

const TX_COLORS: Record<string, string> = {
  deposit: "#43A047",
  withdrawal: "#E53935",
  bet: "#FBC02D",
  win: "#43A047",
  referral: "#43A047",
  bonus: "#D4AF37",
  wallet_adjustment: "#8B8FA8",
};

export default function WalletScreen() {
  const { isAuthenticated } = useAuth();
  const [tab, setTab] = useState<TabType>("overview");
  const [depositAmount, setDepositAmount] = useState("100");
  const [depositRef, setDepositRef] = useState("");
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [qrReference, setQrReference] = useState("");

  const { data: walletData, refetch: refetchWallet } = useGetWallet({ query: { enabled: isAuthenticated } });
  const { data: txData, refetch: refetchTx } = useGetTransactions({ page: 1, limit: 20 }, { query: { enabled: isAuthenticated } });
  const {
    data: upiData,
    isLoading: isUpiLoading,
    isFetching: isUpiFetching,
    error: upiError,
    refetch: refetchUpi,
  } = useGetUpiDetails({ query: { enabled: isAuthenticated && tab === "deposit" } });
  const { data: limitsData } = useGetPaymentLimits({ query: { enabled: isAuthenticated } });

  const depositMutation = useCreateDepositRequest();
  const withdrawMutation = useCreateWithdrawalRequest();

  const wallet = walletData as any;
  const txs = (txData as any)?.transactions || [];
  const upi = upiData as any;
  const upiErrorStatus = Number.isInteger((upiError as any)?.status) ? (upiError as any).status as number : null;
  const limits = limitsData as any;
  const minDepositAmount = Math.max(100, Number(limits?.minDeposit ?? 100));
  const minWithdrawalAmount = Math.max(500, Number(limits?.minWithdrawal ?? 500));
  const normalizedDepositAmount = depositAmount.trim();
  const parsedDepositAmount = Number(normalizedDepositAmount);
  const isDepositAmountValid =
    /^\d+(?:\.\d{1,2})?$/.test(normalizedDepositAmount) &&
    Number.isFinite(parsedDepositAmount) &&
    parsedDepositAmount >= minDepositAmount &&
    parsedDepositAmount <= MAX_DEPOSIT_AMOUNT;
  const normalizedWithdrawAmount = withdrawAmount.trim();
  const parsedWithdrawAmount = Number(normalizedWithdrawAmount);
  const isWithdrawAmountValid =
    /^\d+(?:\.\d{1,2})?$/.test(normalizedWithdrawAmount) &&
    Number.isFinite(parsedWithdrawAmount) &&
    parsedWithdrawAmount >= minWithdrawalAmount &&
    parsedWithdrawAmount <= MAX_DEPOSIT_AMOUNT;
  const withdrawAmountPaise = Math.round(parsedWithdrawAmount * 100);
  const withdrawFeePaise = Math.round((withdrawAmountPaise * WITHDRAWAL_FEE_RATE_PERCENT) / 100);
  const withdrawFee = withdrawFeePaise / 100;
  const withdrawPayout = (withdrawAmountPaise - withdrawFeePaise) / 100;
  const upiPaymentUri = useMemo(() => {
    if (!isDepositAmountValid || !upi?.upiId || !qrReference) return null;
    return createUpiPaymentUri(
      upi.upiId,
      upi.displayName || "3 Batti",
      parsedDepositAmount,
      qrReference,
    );
  }, [isDepositAmountValid, parsedDepositAmount, qrReference, upi?.displayName, upi?.upiId]);

  if (!isAuthenticated) {
    return (
      <View style={styles.center}>
        <Text style={styles.emptyTitle}>Login to manage wallet</Text>
      </View>
    );
  }

  const handleDeposit = async () => {
    if (!isDepositAmountValid) {
      Alert.alert("Invalid amount", `Enter an amount from ₹${minDepositAmount} with no more than two decimal places.`);
      return;
    }
    if (!qrReference || !upiPaymentUri) {
      Alert.alert("UPI payment unavailable", "Choose a UPI app or display the payment QR before submitting.");
      return;
    }
    if (!depositRef.trim()) {
      Alert.alert("Required", "Please enter UTR/Reference ID");
      return;
    }
    try {
      await depositMutation.mutateAsync({
        data: { amount: parsedDepositAmount, referenceId: depositRef.trim() },
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert("Request Submitted ✓", "Your deposit is under review. It will be credited within 30 minutes.");
      setDepositAmount("");
      setDepositRef("");
      setQrReference("");
      refetchWallet();
      refetchTx();
    } catch (e: any) {
      Alert.alert("Error", e?.data?.message || "Deposit failed");
    }
  };

  const handleOpenUpiApp = async (providerId: UpiProvider) => {
    if (!isDepositAmountValid) {
      Alert.alert("Invalid amount", `Enter an amount from ₹${minDepositAmount} with no more than two decimal places.`);
      return;
    }
    if (upiError) {
      Alert.alert("UPI unavailable", "Retry loading the UPI details before starting a payment.");
      return;
    }
    if (!upi?.upiId) {
      Alert.alert("UPI unavailable", "An active UPI ID is not configured yet. Please contact support.");
      return;
    }
    const reference = qrReference || createPaymentReference();
    const paymentUri = createUpiPaymentUri(
      upi.upiId,
      upi.displayName || "3 Batti",
      parsedDepositAmount,
      reference,
    );
    if (!qrReference) setQrReference(reference);
    const provider = UPI_PROVIDERS.find((candidate) => candidate.id === providerId);

    try {
      if (Platform.OS === "android") {
        await IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
          data: paymentUri,
          ...(provider?.packageName ? { packageName: provider.packageName } : {}),
        });
        return;
      }
      await Linking.openURL(paymentUri);
    } catch {
      try {
        if (Platform.OS === "android") {
          await IntentLauncher.startActivityAsync("android.intent.action.VIEW", { data: paymentUri });
          return;
        }
        await Linking.openURL(paymentUri);
      } catch {
        Alert.alert(
          "Could not open a UPI app",
          "The amount-prefilled QR is ready below. Scan it with any installed UPI app.",
        );
      }
    }
  };

  const handleWithdraw = async () => {
    const amt = parsedWithdrawAmount;
    if (!isWithdrawAmountValid) {
      Alert.alert("Invalid withdrawal amount", `Enter ₹${minWithdrawalAmount} or more, with up to two decimal places.`);
      return;
    }
    if (amt > Number(wallet?.balance || 0)) {
      Alert.alert("Insufficient Balance", "You don't have enough balance");
      return;
    }
    try {
      const result = await withdrawMutation.mutateAsync({ data: { amount: amt, method: "upi" } }) as any;
      const fee = Number(result?.feeAmount ?? withdrawFee);
      const payout = Number(result?.payoutAmount ?? withdrawPayout);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert(
        "Withdrawal Requested ✓",
        `Wallet debit ₹${amt.toFixed(2)} · 3% deduction ₹${fee.toFixed(2)} · payout ₹${payout.toFixed(2)} if approved.`,
      );
      setWithdrawAmount("");
      refetchWallet();
      refetchTx();
    } catch (e: any) {
      Alert.alert("Error", e?.data?.message || "Withdrawal failed");
    }
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: "#0A0C10" }}
      contentContainerStyle={{ paddingBottom: 120 }}
      showsVerticalScrollIndicator={false}
    >
      {/* Balance Card */}
      <LinearGradient
        colors={["#1A1200", "#2A1E00", "#1A1D28"]}
        style={styles.balanceCard}
      >
        <View style={styles.balanceGoldBar} />
        <Text style={styles.balanceLabel}>TOTAL BALANCE</Text>
        <Text style={styles.balanceValue}>₹{Number(wallet?.balance || 0).toFixed(2)}</Text>
        <View style={styles.statsRow}>
          <View style={styles.statItem}>
            <Text style={styles.statLabel}>Deposited</Text>
            <Text style={[styles.statValue, { color: "#43A047" }]}>₹{Number(wallet?.totalDeposited || 0).toFixed(0)}</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statItem}>
            <Text style={styles.statLabel}>Won</Text>
            <Text style={[styles.statValue, { color: "#D4AF37" }]}>₹{Number(wallet?.totalWon || 0).toFixed(0)}</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statItem}>
            <Text style={styles.statLabel}>Withdrawn</Text>
            <Text style={[styles.statValue, { color: "#E53935" }]}>₹{Number(wallet?.totalWithdrawn || 0).toFixed(0)}</Text>
          </View>
        </View>
      </LinearGradient>

      <View style={{ paddingHorizontal: 16, paddingTop: 16 }}>
        {/* Tab switcher */}
        <View style={styles.tabs}>
          {(["overview", "deposit", "withdraw"] as TabType[]).map((t) => (
            <TouchableOpacity
              key={t}
              style={styles.tabBtn}
              onPress={() => {
                setTab(t);
                Haptics.selectionAsync();
              }}
            >
              {tab === t ? (
                <LinearGradient
                  colors={["#D4AF37", "#A07820"]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 0 }}
                  style={styles.tabBtnActive}
                >
                  <Text style={styles.tabTextActive}>
                    {t.charAt(0).toUpperCase() + t.slice(1)}
                  </Text>
                </LinearGradient>
              ) : (
                <Text style={styles.tabText}>
                  {t.charAt(0).toUpperCase() + t.slice(1)}
                </Text>
              )}
            </TouchableOpacity>
          ))}
        </View>

        {/* Overview Tab */}
        {tab === "overview" && (
          <View>
            <Text style={styles.sectionTitle}>Recent Transactions</Text>
            {txs.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyText}>No transactions yet</Text>
              </View>
            ) : (
              txs.map((tx: any) => (
                <View key={tx.id} style={styles.txRow}>
                  <View style={[styles.txIcon, { backgroundColor: (TX_COLORS[tx.type] || "#888") + "22" }]}>
                    <Text style={[styles.txIconText, { color: TX_COLORS[tx.type] || "#888" }]}>
                      {TX_ICONS[tx.type] || "?"}
                    </Text>
                  </View>
                  <View style={styles.txInfo}>
                    <Text style={styles.txType}>{tx.type.charAt(0).toUpperCase() + tx.type.slice(1)}</Text>
                    <Text style={styles.txDate}>{format(new Date(tx.createdAt), "dd MMM, HH:mm")}</Text>
                  {tx.type === "withdrawal" && Number(tx.feeAmount || 0) > 0 && (
                    <Text style={styles.txFee}>
                      3% deduction ₹{Number(tx.feeAmount).toFixed(2)} · payout ₹{Number(tx.payoutAmount ?? Number(tx.amount) - Number(tx.feeAmount)).toFixed(2)}
                    </Text>
                  )}
                  </View>
                  <View style={styles.txAmountCol}>
                    <Text style={[styles.txAmount, { color: TX_COLORS[tx.type] || "#F0EAD6" }]}>
                      {TX_ICONS[tx.type]}{Number(tx.amount).toFixed(2)}
                    </Text>
                    <View style={[styles.txStatusBadge, { backgroundColor: tx.status === "approved" ? "#43A04722" : tx.status === "pending" ? "#FBC02D22" : "#E5393522" }]}>
                      <Text style={[styles.txStatus, { color: tx.status === "approved" ? "#43A047" : tx.status === "pending" ? "#FBC02D" : "#E53935" }]}>
                        {tx.status}
                      </Text>
                    </View>
                  </View>
                </View>
              ))
            )}
          </View>
        )}

        {/* Deposit Tab */}
        {tab === "deposit" && (
          <View style={styles.form}>
            <View style={styles.inputWrapper}>
              <Text style={styles.inputLabel}>Amount to add (₹)</Text>
              <TextInput
                testID="deposit-amount"
                style={styles.input}
                placeholder="Enter ₹100 or more"
                placeholderTextColor="#4A4E6A"
                value={depositAmount}
                onChangeText={(value) => {
                  setDepositAmount(value);
                  const amount = Number(value.trim());
                  setQrReference(
                    /^\d+(?:\.\d{1,2})?$/.test(value.trim()) &&
                      Number.isFinite(amount) &&
                      amount >= minDepositAmount &&
                      amount <= MAX_DEPOSIT_AMOUNT
                      ? createPaymentReference()
                      : "",
                  );
                }}
                keyboardType="decimal-pad"
              />
              <Text style={styles.amountHint}>Minimum ₹{minDepositAmount}. Enter up to two decimal places.</Text>
            </View>

            <View style={styles.upiCard}>
              <Text style={styles.upiChoiceTitle}>Choose a UPI app</Text>
              <Text style={styles.upiHint}>
                {isDepositAmountValid
                  ? `The payment request will open with ₹${parsedDepositAmount.toFixed(2)} filled in.`
                  : `Enter at least ₹${minDepositAmount} to continue.`}
              </Text>
              <View style={styles.providerGrid}>
                {UPI_PROVIDERS.map((provider) => (
                  <TouchableOpacity
                    key={provider.id}
                    testID={`upi-provider-${provider.id}`}
                    accessibilityLabel={`Pay with ${provider.name}`}
                    style={[
                      styles.providerButton,
                      (!isDepositAmountValid || isUpiFetching || Boolean(upiError) || !upi?.upiId) && styles.disabledActionBtn,
                    ]}
                    onPress={() => void handleOpenUpiApp(provider.id)}
                    disabled={!isDepositAmountValid || isUpiFetching || Boolean(upiError) || !upi?.upiId}
                    activeOpacity={0.8}
                  >
                    <View style={[styles.providerLogo, { backgroundColor: `${provider.color}22`, borderColor: `${provider.color}77` }]}>
                      {provider.id === "googlePay" ? (
                        <FontAwesome5 name="google-pay" size={24} color={provider.color} />
                      ) : provider.id === "paytm" ? (
                        <Text style={styles.paytmLogoText}>
                          <Text style={{ color: "#00BAF2" }}>pay</Text>
                          <Text style={{ color: "#002970" }}>tm</Text>
                        </Text>
                      ) : provider.id === "bharatPe" ? (
                        <Text style={styles.bharatPeLogoText}>BharatPe</Text>
                      ) : (
                        <Text style={[styles.providerLogoText, { color: provider.color }]}>↗</Text>
                      )}
                    </View>
                    <Text style={styles.providerName}>{provider.name}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              {isUpiFetching && <ActivityIndicator color="#D4AF37" />}
            </View>

            {upiPaymentUri && (
              <View style={styles.upiCard}>
                <View style={styles.qrSection}>
                  <Text style={styles.qrScanLabel}>Scan to pay exactly ₹{parsedDepositAmount.toFixed(2)}</Text>
                  <Text style={styles.upiHint}>Pay to: {upi.displayName || "3 Batti"} · {upi.upiId}</Text>
                  <View style={styles.qrImageWrapper}>
                    <QRCode
                      value={upiPaymentUri}
                      size={210}
                      color="#0A0C10"
                      backgroundColor="#FFFFFF"
                    />
                  </View>
                </View>
                <Text style={styles.upiHint}>
                  Use the QR from another device, or select an app above. Your UTR is still checked by an admin before the wallet is credited.
                </Text>
              </View>
            )}

            {upiError ? (
              <View style={styles.upiCard}>
                <Text style={styles.upiHint}>
                  UPI details could not be loaded{upiErrorStatus ? ` (HTTP ${upiErrorStatus})` : ""}. Payment buttons are paused until details load.
                </Text>
                <TouchableOpacity
                  testID="retry-upi-details"
                  accessibilityRole="button"
                  onPress={() => void refetchUpi()}
                  disabled={isUpiFetching}
                  style={[styles.retryUpiButton, isUpiFetching && styles.disabledActionBtn]}
                >
                  <Text style={styles.retryUpiButtonText}>{isUpiFetching ? "Retrying…" : "Retry UPI details"}</Text>
                </TouchableOpacity>
              </View>
            ) : !upi?.upiId && !isUpiLoading ? (
              <View style={styles.upiCard}>
                <Text style={styles.upiHint}>No active UPI ID is configured. Please contact support.</Text>
              </View>
            ) : null}

            <View style={styles.inputWrapper}>
              <Text style={styles.inputLabel}>UTR / Transaction Reference ID</Text>
              <TextInput
                testID="deposit-utr"
                style={styles.input}
                placeholder="Enter UTR / transaction reference"
                placeholderTextColor="#4A4E6A"
                value={depositRef}
                onChangeText={setDepositRef}
              />
            </View>
            <TouchableOpacity
              testID="submit-deposit"
              onPress={handleDeposit}
              disabled={depositMutation.isPending || !isDepositAmountValid || !qrReference || !upi?.upiId || !depositRef.trim()}
              activeOpacity={0.85}
            >
              <LinearGradient
                colors={["#D4AF37", "#A07820"]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 0 }}
                style={[
                  styles.actionBtn,
                  (depositMutation.isPending || !isDepositAmountValid || !qrReference || !upi?.upiId || !depositRef.trim()) && styles.disabledActionBtn,
                ]}
              >
                {depositMutation.isPending ? <ActivityIndicator color="#0A0C10" /> : <Text style={styles.actionBtnText}>Submit Deposit Request</Text>}
              </LinearGradient>
            </TouchableOpacity>
          </View>
        )}

        {/* Withdraw Tab */}
        {tab === "withdraw" && (
          <View style={styles.form}>
            <View style={styles.withdrawBalanceCard}>
              <Text style={styles.withdrawBalanceLabel}>Available Balance</Text>
              <Text style={styles.withdrawBalance}>₹{Number(wallet?.balance || 0).toFixed(2)}</Text>
            </View>
            <View style={styles.inputWrapper}>
              <Text style={styles.inputLabel}>Withdrawal Amount</Text>
              <TextInput
                testID="withdrawal-amount"
                style={styles.input}
                placeholder={`Minimum ₹${minWithdrawalAmount}`}
                placeholderTextColor="#4A4E6A"
                value={withdrawAmount}
                onChangeText={setWithdrawAmount}
                keyboardType="decimal-pad"
              />
            </View>
            {isWithdrawAmountValid && (
              <View style={styles.withdrawBreakdown}>
                <View style={styles.withdrawBreakdownRow}>
                  <Text style={styles.withdrawBreakdownLabel}>Wallet debit</Text>
                  <Text style={styles.withdrawBreakdownValue}>₹{(withdrawAmountPaise / 100).toFixed(2)}</Text>
                </View>
                <View style={styles.withdrawBreakdownRow}>
                  <Text style={styles.withdrawBreakdownLabel}>Deduction (3%)</Text>
                  <Text style={styles.withdrawBreakdownValue}>−₹{withdrawFee.toFixed(2)}</Text>
                </View>
                <View style={[styles.withdrawBreakdownRow, styles.withdrawPayoutRow]}>
                  <Text style={styles.withdrawPayoutLabel}>Payout if approved</Text>
                  <Text style={styles.withdrawPayoutValue}>₹{withdrawPayout.toFixed(2)}</Text>
                </View>
                <Text style={styles.withdrawBreakdownHint}>If the request is rejected, the full wallet debit is refunded.</Text>
              </View>
            )}
            <Text style={styles.hintText}>Minimum withdrawal ₹{minWithdrawalAmount}. Ensure your bank/UPI details are saved in Profile before withdrawing.</Text>
            <TouchableOpacity
              testID="withdrawal-request"
              onPress={handleWithdraw}
              disabled={withdrawMutation.isPending || !isWithdrawAmountValid || parsedWithdrawAmount > Number(wallet?.balance || 0)}
              activeOpacity={0.85}
            >
              <LinearGradient
                colors={["#B71C1C", "#E53935"]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 0 }}
                style={[
                  styles.actionBtn,
                  (withdrawMutation.isPending || !isWithdrawAmountValid || parsedWithdrawAmount > Number(wallet?.balance || 0)) && styles.disabledActionBtn,
                ]}
              >
                {withdrawMutation.isPending ? <ActivityIndicator color="#fff" /> : <Text style={[styles.actionBtnText, { color: "#fff" }]}>Request Withdrawal</Text>}
              </LinearGradient>
            </TouchableOpacity>
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  balanceCard: {
    paddingTop: Platform.OS === "web" ? 80 : 52,
    paddingBottom: 24,
    paddingHorizontal: 20,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
  },
  balanceGoldBar: {
    position: "absolute",
    top: 0,
    left: 20,
    right: 20,
    height: 2,
    backgroundColor: "#D4AF37",
    borderRadius: 1,
  },
  balanceLabel: {
    fontSize: 11,
    color: "rgba(212,175,55,0.7)",
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 2,
    marginBottom: 6,
  },
  balanceValue: {
    fontSize: 44,
    fontFamily: "Inter_700Bold",
    color: "#D4AF37",
    marginBottom: 16,
    textShadowColor: "rgba(212,175,55,0.3)",
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 10,
  },
  statsRow: {
    flexDirection: "row",
    backgroundColor: "rgba(0,0,0,0.3)",
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.1)",
  },
  statItem: { flex: 1, alignItems: "center" },
  statLabel: { fontSize: 11, color: "rgba(240,234,214,0.5)", fontFamily: "Inter_400Regular" },
  statValue: { fontSize: 14, fontFamily: "Inter_700Bold", marginTop: 2 },
  statDivider: { width: 1, backgroundColor: "rgba(212,175,55,0.15)" },
  tabs: {
    flexDirection: "row",
    backgroundColor: "#12151E",
    borderRadius: 14,
    padding: 4,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: "#242840",
  },
  tabBtn: { flex: 1, alignItems: "center" },
  tabBtnActive: { width: "100%", paddingVertical: 10, alignItems: "center", borderRadius: 10 },
  tabText: { fontSize: 13, color: "#8B8FA8", fontFamily: "Inter_500Medium", paddingVertical: 10 },
  tabTextActive: { fontSize: 13, color: "#0A0C10", fontFamily: "Inter_700Bold" },
  sectionTitle: { fontSize: 16, fontFamily: "Inter_700Bold", color: "#F0EAD6", marginBottom: 12 },
  emptyCard: { backgroundColor: "#12151E", borderRadius: 14, padding: 24, alignItems: "center", borderWidth: 1, borderColor: "#242840" },
  emptyText: { fontSize: 14, color: "#8B8FA8", fontFamily: "Inter_400Regular" },
  txRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#1A1D28",
  },
  txIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
    marginRight: 12,
  },
  txIconText: { fontSize: 18, fontFamily: "Inter_700Bold" },
  txInfo: { flex: 1 },
  txType: { fontSize: 14, fontFamily: "Inter_600SemiBold", color: "#F0EAD6" },
  txDate: { fontSize: 11, color: "#8B8FA8", fontFamily: "Inter_400Regular" },
  txAmountCol: { alignItems: "flex-end" },
  txAmount: { fontSize: 15, fontFamily: "Inter_700Bold" },
  txStatusBadge: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, marginTop: 3 },
  txStatus: { fontSize: 10, fontFamily: "Inter_600SemiBold", textTransform: "capitalize" },
  form: { gap: 14 },
  upiCard: {
    backgroundColor: "#12151E",
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.2)",
  },
  upiChoiceTitle: {
    fontSize: 14,
    color: "#F0EAD6",
    fontFamily: "Inter_700Bold",
    marginBottom: 5,
  },
  providerGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 14,
  },
  providerButton: {
    width: "47%",
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 10,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: "#303449",
    backgroundColor: "#191D29",
  },
  providerLogo: {
    width: 58,
    height: 32,
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  providerLogoText: { fontSize: 16, fontFamily: "Inter_700Bold" },
  paytmLogoText: { fontSize: 14, fontWeight: "900", letterSpacing: -0.8 },
  bharatPeLogoText: { color: "#5D3FD3", fontSize: 10, fontWeight: "900", letterSpacing: -0.3 },
  providerName: { color: "#F0EAD6", fontSize: 12, fontFamily: "Inter_600SemiBold" },
  qrSection: { alignItems: "center", marginBottom: 12 },
  qrScanLabel: {
    fontSize: 12,
    color: "#D4AF37",
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 0.5,
    marginBottom: 10,
  },
  qrImageWrapper: {
    backgroundColor: "#fff",
    borderRadius: 12,
    padding: 8,
    borderWidth: 2,
    borderColor: "#D4AF37",
  },
  amountHint: { fontSize: 11, color: "#8B8FA8", fontFamily: "Inter_400Regular" },
  disabledActionBtn: { opacity: 0.55 },
  txFee: { fontSize: 10, color: "#D4AF37", fontFamily: "Inter_400Regular" },
  upiHint: { fontSize: 12, color: "#8B8FA8", fontFamily: "Inter_400Regular", lineHeight: 18 },
  retryUpiButton: {
    alignSelf: "flex-start",
    marginTop: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.55)",
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  retryUpiButtonText: { color: "#D4AF37", fontSize: 12, fontFamily: "Inter_600SemiBold" },
  inputWrapper: { gap: 6 },
  inputLabel: { fontSize: 12, color: "#8B8FA8", fontFamily: "Inter_500Medium" },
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
  actionBtn: {
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: "center",
  },
  actionBtnText: { fontSize: 15, fontFamily: "Inter_700Bold", color: "#0A0C10" },
  withdrawBalanceCard: {
    backgroundColor: "#12151E",
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: "#242840",
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  withdrawBalanceLabel: { fontSize: 13, color: "#8B8FA8", fontFamily: "Inter_400Regular" },
  withdrawBalance: { fontSize: 20, fontFamily: "Inter_700Bold", color: "#F0EAD6" },
  withdrawBreakdown: {
    backgroundColor: "#12151E",
    borderRadius: 12,
    padding: 14,
    gap: 8,
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.2)",
  },
  withdrawBreakdownRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  withdrawBreakdownLabel: { fontSize: 12, color: "#8B8FA8", fontFamily: "Inter_400Regular" },
  withdrawBreakdownValue: { fontSize: 13, color: "#F0EAD6", fontFamily: "Inter_500Medium" },
  withdrawPayoutRow: { borderTopWidth: 1, borderTopColor: "#242840", paddingTop: 8, marginTop: 2 },
  withdrawPayoutLabel: { fontSize: 13, color: "#F0EAD6", fontFamily: "Inter_600SemiBold" },
  withdrawPayoutValue: { fontSize: 15, color: "#D4AF37", fontFamily: "Inter_700Bold" },
  withdrawBreakdownHint: { fontSize: 10, color: "#8B8FA8", fontFamily: "Inter_400Regular", lineHeight: 15 },
  hintText: { fontSize: 12, color: "#8B8FA8", fontFamily: "Inter_400Regular", lineHeight: 18 },
  center: { flex: 1, justifyContent: "center", alignItems: "center", paddingTop: 80, backgroundColor: "#0A0C10" },
  emptyTitle: { fontSize: 15, color: "#8B8FA8", fontFamily: "Inter_500Medium" },
});
