export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const phone = String(body.phone || "").replace(/\D/g, "");
    const amount = Number(body.amount || 0);
    const bank = body.bank && typeof body.bank === "object" ? body.bank : {};

    const dbUrl = (
      process.env.FIREBASE_DATABASE_URL ||
      "https://subbuy-2cd38-default-rtdb.asia-southeast1.firebasedatabase.app"
    ).replace(/\/+$/, "");

    const authToken = process.env.FIREBASE_DATABASE_SECRET || process.env.FIREBASE_DB_AUTH || "";
    const withAuth = (url) => {
      if (!authToken) return url;
      const sep = url.includes("?") ? "&" : "?";
      return `${url}${sep}auth=${encodeURIComponent(authToken)}`;
    };

    if (!/^\d{10}$/.test(phone)) {
      return res.status(400).json({ ok: false, error: "Valid 10-digit phone number required" });
    }

    const [generalCfg, ladderCfg, userData, rechargesObj, withdrawalsObj] = await Promise.all([
      fetch(withAuth(`${dbUrl}/settings/general.json`)).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(withAuth(`${dbUrl}/settings/withdrawLadder.json`)).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(withAuth(`${dbUrl}/users/${encodeURIComponent(phone)}.json`)).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(withAuth(`${dbUrl}/recharges.json`)).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(withAuth(`${dbUrl}/withdrawals.json`)).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);

    if (!userData || typeof userData !== "object") {
      return res.status(404).json({ ok: false, error: "User not found" });
    }
    if (userData.blocked) {
      return res.status(403).json({ ok: false, error: "Account is blocked by admin" });
    }

    const minWithdraw = Math.max(1, Number(generalCfg?.minWithdraw || 190));
    const feePct = Math.max(0, Number(generalCfg?.withdrawFee ?? 10));

    if (!Number.isFinite(amount) || amount < minWithdraw) {
      return res.status(400).json({ ok: false, error: `Minimum withdrawal is ₹${minWithdraw}` });
    }

    const currentBalance = Number(userData.balance || 0);
    if (amount > currentBalance) {
      return res.status(400).json({ ok: false, error: "Insufficient withdrawable balance" });
    }

    const savedBank = bank.accountNumber ? bank : (userData.bank || {});
    if (!savedBank || !savedBank.accountNumber || !savedBank.ifsc) {
      return res.status(400).json({ ok: false, error: "Bank account details required" });
    }

    const approvedRechargeSum = rechargesObj && typeof rechargesObj === "object"
      ? Object.values(rechargesObj)
          .filter((r) => r && String(r.phone || r.user || "").replace(/\D/g, "") === phone)
          .filter((r) => ["paid", "approved", "completed", "success"].includes(String(r.status || "").toLowerCase()))
          .reduce((sum, r) => sum + Number(r.amount || 0), 0)
      : 0;

    const totalRecharged = Math.max(Number(userData.totalRecharged || 0), approvedRechargeSum);

    const activeWithdrawCount = withdrawalsObj && typeof withdrawalsObj === "object"
      ? Object.values(withdrawalsObj)
          .filter((w) => w && String(w.phone || w.user || "").replace(/\D/g, "") === phone)
          .filter((w) => String(w.status || "").toLowerCase() !== "rejected")
          .length
      : 0;

    if (ladderCfg && ladderCfg.enabled === true) {
      const steps = (Array.isArray(ladderCfg.steps) ? ladderCfg.steps : [1000, 1500, 2500])
        .map((n) => Number(n))
        .filter((n) => Number.isFinite(n) && n > 0);
      const mode = ladderCfg.mode || "total_recharge";
      const tpl = String(ladderCfg.message || "Complete ₹{target} recharge to withdraw");

      const target = mode === "per_withdraw_step"
        ? steps[Math.min(activeWithdrawCount, steps.length - 1)] ?? null
        : steps.find((s) => totalRecharged < s) ?? null;

      if (target !== null && totalRecharged < target) {
        const message = tpl.replace(/\{target\}/g, Number(target).toLocaleString("en-IN"));
        return res.status(403).json({
          ok: false,
          code: "RECHARGE_LADDER_LOCKED",
          requiredRecharge: target,
          totalRecharged,
          error: message,
        });
      }
    }

    const withdrawId = `WD_${phone}_${Date.now()}`;
    const tax = Math.round((amount * feePct) / 100);
    const netAmount = Math.max(0, amount - tax);
    const nextBalance = Math.max(0, currentBalance - amount);
    const nextTotalWithdrawn = Number(userData.totalWithdrawn || 0) + amount;

    const record = {
      id: withdrawId,
      withdrawId,
      orderId: withdrawId,
      phone,
      user: phone,
      amount,
      tax,
      feePct,
      netAmount,
      holder: savedBank.holder || userData.name || "User",
      bankName: savedBank.bankName || "Bank Account",
      bank: `${savedBank.bankName || "Bank"} ••••${String(savedBank.accountNumber).slice(-4)}`,
      accountNumber: String(savedBank.accountNumber),
      ifsc: String(savedBank.ifsc).toUpperCase(),
      date: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour12: true }),
      status: "Pending",
    };

    const [putRes, patchRes] = await Promise.all([
      fetch(withAuth(`${dbUrl}/withdrawals/${encodeURIComponent(withdrawId)}.json`), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(record),
      }),
      fetch(withAuth(`${dbUrl}/users/${encodeURIComponent(phone)}.json`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          balance: nextBalance,
          totalWithdrawn: nextTotalWithdrawn,
        }),
      }),
    ]);

    if (!putRes.ok || !patchRes.ok) {
      return res.status(500).json({ ok: false, error: "Failed to save withdrawal in database" });
    }

    return res.status(200).json({
      ok: true,
      withdrawId,
      balance: nextBalance,
      totalWithdrawn: nextTotalWithdrawn,
      record,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Server error" });
  }
}
