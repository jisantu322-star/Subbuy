const FIREBASE_DB_URL = (process.env.FIREBASE_DB_URL || 'https://subbuy-2cd38-default-rtdb.asia-southeast1.firebasedatabase.app').replace(/\/+$/, '');

function getTodayIST() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

module.exports = async function handler(req, res) {
  try {
    const today = getTodayIST();
    const timeIST = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true });
    const usersRes = await fetch(`${FIREBASE_DB_URL}/users.json`);
    const users = await usersRes.json();
    if (!users || typeof users !== 'object') {
      return res.status(200).json({ ok: true, date: today, processed: 0, totalCredited: 0 });
    }

    let processed = 0;
    let totalCredited = 0;

    for (const [key, user] of Object.entries(users)) {
      if (!user || typeof user !== 'object' || user.blocked) continue;
      if (user.lastIncomeDate === today) continue;

      const orders = Array.isArray(user.orders) ? user.orders : [];
      if (!orders.length) continue;

      let credited = 0;
      const nextOrders = orders.map((o) => {
        const left = Number(o.daysLeft || 0);
        const daily = Number(o.daily || 0);
        if (left > 0 && daily > 0 && o.lastPayoutDate !== today) {
          credited += daily;
          return {
            ...o,
            daysLeft: left - 1,
            earned: Number(o.earned || 0) + daily,
            lastPayoutDate: today,
          };
        }
        return o;
      });

      if (credited > 0) {
        const activities = Array.isArray(user.activities) ? user.activities.slice() : [];
        activities.unshift({
          title: `Daily 12:00 AM Income (${today})`,
          amount: credited,
          type: 'income',
          date: timeIST,
        });
        await fetch(`${FIREBASE_DB_URL}/users/${encodeURIComponent(key)}.json`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            orders: nextOrders,
            lastIncomeDate: today,
            balance: Number(user.balance || 0) + credited,
            totalIncome: Number(user.totalIncome || 0) + credited,
            activities,
          }),
        });
        processed += 1;
        totalCredited += credited;
      }
    }

    return res.status(200).json({ ok: true, date: today, processed, totalCredited });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
