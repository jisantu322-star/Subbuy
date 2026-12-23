import crypto from 'crypto';

const FIREBASE_DB_URL = (process.env.FIREBASE_DB_URL || 'https://subbuy-2cd38-default-rtdb.asia-southeast1.firebasedatabase.app').replace(/\/+$/, '');

function parseIncomingBody(req) {
  if (req.method === 'GET') return req.query || {};
  if (typeof req.body === 'string') {
    const trimmed = req.body.trim();
    if (!trimmed) return {};
    if (trimmed.startsWith('{')) {
      try { return JSON.parse(trimmed); } catch (_) { return {}; }
    }
    const params = new URLSearchParams(trimmed);
    const obj = {};
    for (const [k, v] of params.entries()) obj[k] = v;
    return obj;
  }
  return req.body && typeof req.body === 'object' ? req.body : {};
}

function md5Sign(params, key) {
  const sortedKeys = Object.keys(params)
    .filter((k) => k !== 'sign' && k !== 'signType' && k !== 'sign_type' && params[k] !== '' && params[k] !== undefined && params[k] !== null)
    .sort();
  const str = sortedKeys.map((k) => `${k}=${params[k]}`).join('&') + `&key=${key}`;
  return crypto.createHash('md5').update(str).digest('hex').toLowerCase();
}

function timingSafeHexEqual(a, b) {
  const bufA = Buffer.from(String(a || '').toLowerCase(), 'utf8');
  const bufB = Buffer.from(String(b || '').toLowerCase(), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function creditReferralCommissions(buyerPhone, amount, orderId, timeIST) {
  const allRes = await fetch(`${FIREBASE_DB_URL}/users.json`);
  const allUsers = await allRes.json();
  if (!allUsers || typeof allUsers !== 'object') return;

  const entries = Object.entries(allUsers).map(([key, val]) => ({
    key,
    phone: String(val?.phone || key || '').replace(/\D/g, ''),
    data: val || {},
  }));
  const byPhone = new Map(entries.map((e) => [e.phone, e]));
  const byCode = new Map(
    entries
      .filter((e) => e.data?.refCode)
      .map((e) => [String(e.data.refCode).trim().toUpperCase(), e])
  );

  const buyer = byPhone.get(buyerPhone);
  if (!buyer || !buyer.data?.invitedBy) return;

  const rates = [
    { level: 1, rate: 0.10 },
    { level: 2, rate: 0.05 },
    { level: 3, rate: 0.02 },
  ];

  let cursorCode = String(buyer.data.invitedBy || '').trim().toUpperCase();
  const visited = new Set([buyerPhone]);

  for (const { level, rate } of rates) {
    if (!cursorCode) break;
    const inviter = byCode.get(cursorCode);
    if (!inviter || visited.has(inviter.phone)) break;
    visited.add(inviter.phone);

    const commission = Number((amount * rate).toFixed(2));
    if (commission > 0) {
      const nextBal = Number(inviter.data.balance || 0) + commission;
      const nextInc = Number(inviter.data.totalIncome || 0) + commission;
      const activities = Array.isArray(inviter.data.activities) ? inviter.data.activities.slice() : [];
      activities.unshift({
        title: `L${level} Referral Bonus (${orderId})`,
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
    }
    cursorCode = String(inviter.data.invitedBy || '').trim().toUpperCase();
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).send('method not allowed');
  }

  try {
    const payload = parseIncomingBody(req);
    const orderId = String(payload.mchOrderNo || payload.mch_order_no || payload.orderId || payload.out_trade_no || '').trim();
    const tradeResult = String(payload.tradeResult || payload.trade_result || payload.status || payload.payStatus || '').trim();
    const amount = Number(payload.amount || payload.trade_amount || payload.oriAmount || payload.orderAmount || 0);
    const receivedSign = String(payload.sign || '').toLowerCase();

    if (!orderId) {
      return res.status(400).send('missing orderId');
    }

    let apiKey = String(process.env.WATCHPAY_PAY_KEY || process.env.WATCHPAY_API_KEY || process.env.PAY_KEY || '').trim();
    if (!apiKey && FIREBASE_DB_URL) {
      try {
        const gwRes = await fetch(`${FIREBASE_DB_URL}/gateways/watchpay.json`);
        const gw = await gwRes.json();
        if (gw?.apiKey) apiKey = String(gw.apiKey).trim();
      } catch (_) {}
    }

    const strictSign = process.env.WEBHOOK_REQUIRE_SIGN !== 'false';
    if (apiKey) {
      if (!receivedSign) {
        if (strictSign) return res.status(401).send('missing sign');
      } else {
        const expectedSign = md5Sign(payload, apiKey);
        if (!timingSafeHexEqual(expectedSign, receivedSign)) {
          return res.status(403).send('invalid sign');
        }
      }
    }

    const isSuccess = ['1', 'success', 'paid'].includes(tradeResult.toLowerCase());
    if (!isSuccess) {
      return res.status(200).send('success');
    }

    const recUrl = `${FIREBASE_DB_URL}/recharges/${encodeURIComponent(orderId)}.json`;
    const recRes = await fetch(recUrl);
    const existingRec = await recRes.json();

    if (existingRec && existingRec.status === 'Approved' && existingRec.notified) {
      return res.status(200).send('success');
    }

    const phone = String(existingRec?.phone || existingRec?.user || orderId.split('_')[1] || '').replace(/\D/g, '');
    const finalAmount = Number.isFinite(amount) && amount > 0 ? amount : Number(existingRec?.amount || 0);
    const timeIST = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true });

    await fetch(recUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'Approved',
        paidAt: timeIST,
        utr: String(payload.orderNo || payload.tradeNo || existingRec?.utr || 'WatchPay'),
      }),
    });

    let userName = phone ? `User ${phone.slice(-4)}` : 'Subway User';
    if (phone && finalAmount > 0 && (!existingRec || existingRec.status !== 'Approved')) {
      const userUrl = `${FIREBASE_DB_URL}/users/${encodeURIComponent(phone)}.json`;
      const uRes = await fetch(userUrl);
      const userData = await uRes.json();
      if (userData && typeof userData === 'object') {
        userName = userData.name || userName;
        const nextRecBal = Number(userData.rechargeBalance || 0) + finalAmount;
        const activities = Array.isArray(userData.activities) ? userData.activities.slice() : [];
        activities.unshift({
          title: `Recharge Success (${orderId})`,
          amount: finalAmount,
          type: 'recharge',
          date: timeIST,
        });
        await fetch(userUrl, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rechargeBalance: nextRecBal, activities }),
        });
      }
      await creditReferralCommissions(phone, finalAmount, orderId, timeIST);
    }

    if (phone && !existingRec?.notified) {
      const proto = req.headers['x-forwarded-proto'] || 'https';
      const host = req.headers.host;
      if (host) {
        try {
          const tgRes = await fetch(`${proto}://${host}/api/telegram-notify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              eventType: 'recharge',
              phone,
              amount: finalAmount,
              extra: {
                userId: phone,
                name: userName,
                gateway: 'WatchPay',
                orderId,
                status: 'Approved',
                date: timeIST,
              },
            }),
          });
          if (tgRes.ok) {
            await fetch(recUrl, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ notified: true }),
            });
          }
        } catch (_) {}
      }
    }

    return res.status(200).send('success');
  } catch (err) {
    console.error('Webhook error:', err);
    return res.status(500).send('error');
  }
}
