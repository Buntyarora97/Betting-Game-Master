import { useRoute, useLocation } from "wouter";
import {
  useGetAdminUser,
  useUpdateAdminUser,
  useAdjustUserWallet,
  useResetAdminUserMpin,
  getGetAdminUserQueryKey,
  getGetAdminUsersQueryKey,
  getGetAdminDashboardQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { format } from "date-fns";
import { ArrowLeft, KeyRound, ShieldAlert, ShieldCheck, Wallet } from "lucide-react";
import { useState } from "react";
import { QueryError } from "@/components/query-error";

export default function UserDetail() {
  const [, params] = useRoute("/users/:id");
  const [, setLocation] = useLocation();
  const userId = parseInt(params?.id || "0", 10);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [walletOpen, setWalletOpen] = useState(false);
  const [walletType, setWalletType] = useState<"credit" | "debit">("credit");
  const [walletAmount, setWalletAmount] = useState("");
  const [walletReason, setWalletReason] = useState("");
  const [resetMpinOpen, setResetMpinOpen] = useState(false);
  const [newMpin, setNewMpin] = useState("");
  const [confirmMpin, setConfirmMpin] = useState("");
  const [identityVerified, setIdentityVerified] = useState(false);
  const [resetMpinDone, setResetMpinDone] = useState(false);

  const { data, isLoading, error, refetch, isFetching } = useGetAdminUser(userId, {
    query: { queryKey: getGetAdminUserQueryKey(userId), enabled: !!userId },
  });

  const updateMutation = useUpdateAdminUser();
  const walletMutation = useAdjustUserWallet();
  const resetMpinMutation = useResetAdminUserMpin();

  const userDetail = data as any;

  const handleResetMpin = () => {
    if (!identityVerified) {
      toast({ title: "Verify the account holder first", variant: "destructive" });
      return;
    }
    if (!/^\d{6}$/.test(newMpin) || newMpin !== confirmMpin) {
      toast({ title: "Check the new MPIN", description: "Enter the same six-digit MPIN twice.", variant: "destructive" });
      return;
    }
    if (!window.confirm(`Reset the MPIN for ${userDetail?.user?.name || "this user"}? Only share it after identity verification.`)) return;

    resetMpinMutation.mutate(
      { userId, data: { newMpin, identityVerified: true } },
      {
        onSuccess: () => {
          toast({ title: "MPIN reset", description: "Share the new MPIN only with the verified account holder." });
          setResetMpinDone(true);
          queryClient.invalidateQueries({ queryKey: getGetAdminUserQueryKey(userId) });
        },
        onError: (e: any) => toast({ title: "MPIN reset failed", description: e?.data?.message || e.message, variant: "destructive" }),
      },
    );
  };

  const toggleBlock = () => {
    if (!userDetail?.user) return;
    const action = userDetail.user.isBlocked ? "unblock" : "block";
    if (!window.confirm(`Are you sure you want to ${action} ${userDetail.user.name || "this user"}?`)) return;
    updateMutation.mutate(
      { userId, data: { isBlocked: !userDetail.user.isBlocked, kycStatus: userDetail.user.kycStatus } },
      {
        onSuccess: () => {
          toast({ title: userDetail.user.isBlocked ? "User unblocked" : "User blocked" });
          queryClient.invalidateQueries({ queryKey: getGetAdminUserQueryKey(userId) });
          queryClient.invalidateQueries({ queryKey: getGetAdminUsersQueryKey() });
        },
        onError: (e: any) => toast({ title: "Error", description: e?.data?.message || e.message, variant: "destructive" }),
      }
    );
  };

  const handleWalletAdjust = () => {
    const amount = Number(walletAmount);
    const currentBalance = Number(userDetail?.wallet?.balance ?? userDetail?.user?.walletBalance ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast({ title: "Enter a valid amount", description: "Amount must be greater than ₹0.", variant: "destructive" });
      return;
    }
    if (walletType === "debit" && amount > currentBalance) {
      toast({ title: "Insufficient wallet balance", variant: "destructive" });
      return;
    }
    if (!walletReason.trim()) {
      toast({ title: "Add a reason", description: "A reason is required for the audit log.", variant: "destructive" });
      return;
    }
    if (!/^\d+(?:\.\d{1,2})?$/.test(walletAmount.trim()) || walletReason.trim().length > 500) {
      toast({ title: "Check the adjustment", description: "Use up to two decimal places and a reason under 500 characters.", variant: "destructive" });
      return;
    }
    if (!window.confirm(`Confirm ${walletType} of ₹${amount.toFixed(2)} for ${userDetail.user.name}? Reason: ${walletReason.trim()}`)) return;
    walletMutation.mutate(
      { userId, data: { type: walletType, amount, reason: walletReason.trim() } },
      {
        onSuccess: () => {
          toast({ title: "Wallet adjusted successfully" });
          setWalletOpen(false);
          setWalletAmount("");
          setWalletReason("");
          queryClient.invalidateQueries({ queryKey: getGetAdminUserQueryKey(userId) });
          queryClient.invalidateQueries({ queryKey: getGetAdminUsersQueryKey() });
          queryClient.invalidateQueries({ queryKey: getGetAdminDashboardQueryKey() });
        },
        onError: (e: any) => toast({ title: "Error", description: e?.data?.message || e.message, variant: "destructive" }),
      }
    );
  };

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-48" />
        <div className="grid md:grid-cols-2 gap-4">
          {[1,2,3,4].map(i => <Skeleton key={i} className="h-40 w-full" />)}
        </div>
      </div>
    );
  }

  if (!userDetail?.user) {
    if (error) {
      return <QueryError error={error} title="User details could not be loaded" onRetry={() => void refetch()} retrying={isFetching} />;
    }
    return <div className="text-destructive">User not found.</div>;
  }

  const { user, wallet, recentBets, recentTransactions } = userDetail;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="sm" onClick={() => setLocation("/users")}>
          <ArrowLeft className="w-4 h-4 mr-1" />Back
        </Button>
        <h2 className="text-2xl font-bold">{user.name}</h2>
        <Badge variant={user.isBlocked ? "destructive" : "secondary"}>
          {user.isBlocked ? "Blocked" : "Active"}
        </Badge>
        <Badge variant={user.kycStatus === "verified" ? "default" : "outline"}>
          KYC: {user.kycStatus}
        </Badge>
      </div>

      <div className="flex gap-2">
        <Button
          variant={user.isBlocked ? "default" : "destructive"}
          size="sm"
          onClick={toggleBlock}
          disabled={updateMutation.isPending}
        >
          {user.isBlocked ? <><ShieldCheck className="w-4 h-4 mr-1" />Unblock User</> : <><ShieldAlert className="w-4 h-4 mr-1" />Block User</>}
        </Button>
        <Button variant="outline" size="sm" onClick={() => setResetMpinOpen(true)}>
          <KeyRound className="w-4 h-4 mr-1" />Reset MPIN
        </Button>
        <Dialog
          open={resetMpinOpen}
          onOpenChange={(open) => {
            setResetMpinOpen(open);
            if (!open) {
              setNewMpin("");
              setConfirmMpin("");
              setIdentityVerified(false);
              setResetMpinDone(false);
            }
          }}
        >
          <DialogContent>
            <DialogHeader><DialogTitle>Reset user MPIN</DialogTitle></DialogHeader>
            {resetMpinDone ? (
              <div className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  MPIN reset successfully. Share it only with the identity-verified user through a private, trusted channel. Closing this dialog clears it.
                </p>
                <div className="rounded-md border bg-muted px-4 py-3 text-center font-mono text-2xl tracking-[0.35em] select-all">
                  {newMpin}
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    className="flex-1"
                    onClick={() => {
                      navigator.clipboard.writeText(newMpin)
                        .then(() => toast({ title: "MPIN copied" }))
                        .catch(() => toast({ title: "Copy failed", description: "Select and copy the displayed MPIN manually.", variant: "destructive" }));
                    }}
                  >
                    Copy MPIN
                  </Button>
                  <Button className="flex-1" onClick={() => setResetMpinOpen(false)}>
                    Done, clear MPIN
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  Verify this person through your trusted support process before resetting. The new MPIN is never written to the audit log.
                </p>
                <div className="space-y-2">
                  <Label htmlFor="new-mpin">New six-digit MPIN</Label>
                  <Input
                    id="new-mpin"
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={6}
                    value={newMpin}
                    onChange={(event) => setNewMpin(event.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="••••••"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="confirm-mpin">Confirm MPIN</Label>
                  <Input
                    id="confirm-mpin"
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={6}
                    value={confirmMpin}
                    onChange={(event) => setConfirmMpin(event.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="••••••"
                  />
                </div>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={identityVerified}
                    onChange={(event) => setIdentityVerified(event.target.checked)}
                    className="mt-1"
                  />
                  I verified this user's identity outside the app.
                </label>
                <Button
                  className="w-full"
                  onClick={handleResetMpin}
                  disabled={resetMpinMutation.isPending || !identityVerified || newMpin.length !== 6 || confirmMpin.length !== 6}
                >
                  {resetMpinMutation.isPending ? "Resetting..." : "Confirm MPIN reset"}
                </Button>
              </>
            )}
          </DialogContent>
        </Dialog>
        <Dialog open={walletOpen} onOpenChange={setWalletOpen}>
          <DialogTrigger asChild>
            <Button variant="outline" size="sm">
              <Wallet className="w-4 h-4 mr-1" />Adjust Wallet
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Adjust Wallet</DialogTitle></DialogHeader>
            <div className="space-y-4 py-2">
              <div className="space-y-1">
                <Label>Type</Label>
                <Select value={walletType} onValueChange={(value) => setWalletType(value as typeof walletType)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="credit">Credit</SelectItem>
                    <SelectItem value="debit">Debit</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Amount (₹)</Label>
                <Input type="number" min="0.01" max="99999999.99" step="0.01" value={walletAmount} onChange={e => setWalletAmount(e.target.value)} placeholder="0.00" />
              </div>
              <div className="space-y-1">
                <Label>Reason</Label>
                <Input maxLength={500} value={walletReason} onChange={e => setWalletReason(e.target.value)} placeholder="Reason for adjustment..." />
              </div>
              <Button className="w-full" onClick={handleWalletAdjust} disabled={walletMutation.isPending || !walletAmount}>
                {walletMutation.isPending ? "Processing..." : "Confirm Adjustment"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <Card>
          <CardHeader><CardTitle>User Info</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">ID</span><span className="font-mono">#{user.id}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Mobile</span><span className="font-mono">{user.mobile}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Email</span><span>{user.email || "-"}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Referral Code</span><span className="font-mono font-semibold">{user.referralCode}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Joined</span><span>{format(new Date(user.createdAt), "dd MMM yyyy")}</span></div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Wallet Summary</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">Current Balance</span><span className="text-lg font-bold">₹{Number(wallet?.balance ?? user.walletBalance).toFixed(2)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Total Deposited</span><span className="text-green-600">₹{Number(wallet?.totalDeposited || 0).toFixed(2)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Total Withdrawn</span><span className="text-red-600">₹{Number(wallet?.totalWithdrawn || 0).toFixed(2)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Total Won</span><span className="text-green-600">₹{Number(wallet?.totalWon || 0).toFixed(2)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Total Lost</span><span className="text-red-600">₹{Number(wallet?.totalLost || 0).toFixed(2)}</span></div>
          </CardContent>
        </Card>
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <Card>
          <CardHeader><CardTitle className="text-base">Recent Bets</CardTitle></CardHeader>
          <CardContent>
            {!recentBets?.length ? (
              <div className="text-center py-6 text-muted-foreground text-sm">No bets yet.</div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Type</TableHead>
                    <TableHead>Selection</TableHead>
                    <TableHead>Amount</TableHead>
                    <TableHead>Result</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recentBets.map((b: any) => (
                    <TableRow key={b.id}>
                      <TableCell className="capitalize">{b.betType}</TableCell>
                      <TableCell className="capitalize font-medium">{b.selection}</TableCell>
                      <TableCell>₹{Number(b.amount).toFixed(2)}</TableCell>
                      <TableCell>
                        <Badge variant={b.status === "won" ? "default" : b.status === "lost" ? "destructive" : "outline"}>
                          {b.status}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Recent Transactions</CardTitle></CardHeader>
          <CardContent>
            {!recentTransactions?.length ? (
              <div className="text-center py-6 text-muted-foreground text-sm">No transactions yet.</div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Type</TableHead>
                    <TableHead>Amount</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Date</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recentTransactions.map((t: any) => (
                    <TableRow key={t.id}>
                      <TableCell className="capitalize">{t.type}</TableCell>
                      <TableCell>₹{Number(t.amount).toFixed(2)}</TableCell>
                      <TableCell>
                        <Badge variant={t.status === "approved" || t.status === "completed" ? "default" : t.status === "rejected" ? "destructive" : "outline"}>
                          {t.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">{format(new Date(t.createdAt), "dd MMM")}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
