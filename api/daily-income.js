export default async function handler(req, res) {
  if (req.method !== "POST" && req.method !== "GET") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const cronSecret = process.env.CRON_SECRET || "";
  if (cronSecret) {
    const authHeader = req.headers?.authorization || "";
    const querySecret = req.query?.secret || "";
    if (authHeader !== `Bearer ${cronSecret}` && querySecret !== cronSecret) {
      return res.status(401).json({ ok: false, error: "Unauthorized" });
    }
  }

  try {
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

    const todayKey = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

    const [usersObj, payoutsObj] = await Promise.all([
      fetch(withAuth(`${dbUrl}/users.json`)).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(withAuth(`${dbUrl}/payoutLogs/${todayKey}.json`)).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);

    if (!usersObj || typeof usersObj !== "object") {
      return res.status(200).json({ ok: true, date: todayKey, creditedUsers: 0, totalCredited: 0 });
    }

    const existingLogs = payoutsObj && typeof payoutsObj === "object" ? payoutsObj : {};
    let creditedUsers = 0;
    let creditedPlans = 0;
    let totalCredited = 0;

    for (const [phoneKey, user] of Object.entries(usersObj)) {
      if (!user || typeof user !== "object" || user.blocked) continue;
      const plansObj = user.plans && typeof user.plans === "object" ? user.plans : null;
      if (!plansObj) continue;

      let userAddBalance = 0;
      let userAddIncome = 0;
      const planPatches = {};
      const logEntries = {};

      for (const [planKey, plan] of Object.entries(plansObj)) {
        if (!plan || typeof plan !== "object") continue;
        const remaining = Number(plan.remainingDays ?? plan.days ?? 0);
        const daily = Number(plan.daily ?? plan.dailyIncome ?? 0);
        if (remaining <= 0 || daily <= 0) continue;

        const payoutId = `${phoneKey}_${planKey}`;
        if (existingLogs[payoutId]) continue;

        userAddBalance += daily;
        userAddIncome += daily;
        creditedPlans += 1;

        planPatches[`${planKey}/remainingDays`] = Math.max(0, remaining - 1);
        planPatches[`${planKey}/earnedSoFar`] = Number(plan.earnedSoFar || 0) + daily;
        planPatches[`${planKey}/lastPayoutDate`] = todayKey;

        logEntries[payoutId] = {
          phone: phoneKey,
          planId: planKey,
          planName: plan.planName || plan.name || "Plan",
          amount: daily,
          creditedTo: "balance",
          date: todayKey,
          at: new Date().toISOString(),
        };
      }

      if (userAddBalance > 0) {
        const nextBalance = Number(user.balance || 0) + userAddBalance;
        const nextTotalIncome = Number(user.totalIncome || 0) + userAddIncome;

        await fetch(withAuth(`${dbUrl}/users/${encodeURIComponent(phoneKey)}.json`), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            balance: nextBalance,
            totalIncome: nextTotalIncome,
          }),
        });

        for (const [subPath, val] of Object.entries(planPatches)) {
          const parts = subPath.split("/");
          const pKey = parts[0];
          const field = parts[1];
          await fetch(withAuth(`${dbUrl}/users/${encodeURIComponent(phoneKey)}/plans/${encodeURIComponent(pKey)}.json`), {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ [field]: val }),
          });
        }

        await fetch(withAuth(`${dbUrl}/payoutLogs/${todayKey}.json`), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(logEntries),
        });

        creditedUsers += 1;
        totalCredited += userAddBalance;
      }
    }

    return res.status(200).json({
      ok: true,
      date: todayKey,
      creditedUsers,
      creditedPlans,
      totalCredited,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Server error" });
  }
}
