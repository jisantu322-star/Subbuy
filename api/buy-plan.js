const FIREBASE_DB_URL = (process.env.FIREBASE_DB_URL || 'https://subbuy-2cd38-default-rtdb.asia-southeast1.firebasedatabase.app').replace(/\/+$/, '');

function getTodayIST() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function getNowIST() {
  return new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true });
}

async function creditProductCommission(buyerPhone, buyerUser, planPrice, planName, orderId, timeIST) {
  const invitedBy = String(buyerUser?.invitedBy || '').trim().toUpperCase();
  if (!invitedBy) return { credited: 0 };

  const allRes = await fetch(`${FIREBASE_DB_URL}/users.json`);
  const allUsers = await allRes.json();
  if (!allUsers || typeof allUsers !== 'object') return { credited: 0 };

  const entries = Object.entries(allUsers).map(([key, val]) => ({
    key,
    phone: String(val?.phone || val?.mobile || key || '').replace(/\D/g, ''),
    data: val || {},
  }));
  const byCode = new Map(
    entries
      .filter((e) => e.data?.refCode)
      .map((e) => [String(e.data.refCode).trim().toUpperCase(), e])
  );

  // Level 1, 2, 3 product commission rates (overridable via env)
  const rates = [
    { level: 1, rate: Number(process.env.PRODUCT_COMM_L1 || 0.10) },
    { level: 2, rate: Number(process.env.PRODUCT_COMM_L2 || 0.05) },
    { level: 3, rate: Number(process.env.PRODUCT_COMM_L3 || 0.02) },
  ];

  let cursorCode = invitedBy;
  const visited = new Set([buyerPhone]);
  let totalCredited = 0;

  for (const { level, rate } of rates) {
    if (!cursorCode || rate <= 0) break;
    const inviter = byCode.get(cursorCode);
    if (!inviter || visited.has(inviter.phone)) break;
    visited.add(inviter.phone);

    const commission = Number((planPrice * rate).toFixed(2));
    if (commission > 0) {
      const nextBal = Number(inviter.data.balance || inviter.data.incomeBal || 0) + commission;
      const nextInc = Number(inviter.data.totalIncome || 0) + commission;
      const activities = Array.isArray(inviter.data.activities) ? inviter.data.activities.slice() : [];
      activities.unshift({
        title: `L${level} Product Commission (${planName} - ${orderId})`,
        amount: commission,
        type: 'team',
        date: timeIST,
      });

      await fetch(`${FIREBASE_DB_URL}/users/${encodeURIComponent(inviter.key)}.json`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          balance: nextBal,
          totalIncome: nextInc,
          activities,
        }),
      });
      totalCredited += commission;
    }
    cursorCode = String(inviter.data.invitedBy || '').trim().toUpperCase();
  }

  return { credited: totalCredited };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const phone = String(body.phone || '').replace(/\D/g, '');
    const planName = String(body.planName || 'Plan').trim();
    const price = Number(body.price || 0);
    const daily = Number(body.daily || 0);
    const days = Math.max(1, parseInt(body.days || 1, 10));

    if (!phone || price <= 0 || daily <= 0) {
      return res.status(400).json({ error: 'Invalid phone, price or daily income' });
    }

    const userUrl = `${FIREBASE_DB_URL}/users/${encodeURIComponent(phone)}.json`;
    const uRes = await fetch(userUrl);
    const user = await uRes.json();
    if (!user || typeof user !== 'object') {
      return res.status(404).json({ error: 'User not found' });
    }

    const recBal = Number(user.rechargeBalance || 0);
    const availBal = Number(user.balance || 0);
    if (recBal + availBal < price) {
      return res.status(400).json({ error: 'Insufficient balance' });
    }

    let nextRecBal = recBal;
    let nextBal = availBal;
    if (nextRecBal >= price) {
      nextRecBal -= price;
    } else {
      const rem = price - nextRecBal;
      nextRecBal = 0;
      nextBal -= rem;
    }

    const orderId = `ORD_${phone}_${Date.now()}`;
    const timeIST = getNowIST();
    const todayIST = getTodayIST();
    const orders = Array.isArray(user.orders) ? user.orders.slice() : [];
    orders.unshift({
      id: orderId,
      name: planName,
      price,
      daily,
      daysTotal: days,
      daysLeft: days,
      earned: 0,
      lastPayoutDate: '',
      date: timeIST,
    });

    const activities = Array.isArray(user.activities) ? user.activities.slice() : [];
    activities.unshift({
      title: `Purchased ${planName} (${orderId})`,
      amount: -price,
      type: 'order',
      date: timeIST,
    });

    await fetch(userUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rechargeBalance: nextRecBal,
        balance: nextBal,
        orders,
        activities,
        lastIncomeDate: user.lastIncomeDate || todayIST,
      }),
    });

    // Automatically credit product referral commission to upline
    const commResult = await creditProductCommission(phone, user, price, planName, orderId, timeIST);

    return res.status(200).json({
      ok: true,
      orderId,
      rechargeBalance: nextRecBal,
      balance: nextBal,
      commissionCredited: commResult.credited,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Buy plan failed' });
  }
};
