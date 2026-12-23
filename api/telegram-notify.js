export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    return res.status(500).json({ ok: false, error: 'TELEGRAM_BOT_TOKEN missing' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const { eventType, phone, amount, extra } = body;
    if (!eventType || !phone) {
      return res.status(400).json({ ok: false, error: 'eventType and phone required' });
    }

    const cleanPhone = String(phone).replace(/\D/g, '') || String(phone);
    const timeIST = new Date().toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour12: true,
    });

    let chatId = '';
    let text = '';

    if (eventType === 'register') {
      chatId = process.env.TELEGRAM_REG_CHANNEL_ID || process.env.TELEGRAM_CHANNEL_ID || process.env.TELEGRAM_CHAT_ID || '';
      const name = escapeHtml(extra?.name ? String(extra.name) : 'Subway User');
      const password = escapeHtml(extra?.password ? String(extra.password) : '-');
      const refCode = escapeHtml(extra?.refCode ? String(extra.refCode) : '-');
      const invitedBy = escapeHtml(extra?.invitedBy ? String(extra.invitedBy) : 'Direct');
      const totalUsers = escapeHtml(String(extra?.totalUsers ?? '-'));

      text =
        `🎉 <b>New Registration Alert!</b> 🎉\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `👤 <b>User Info:</b>\n` +
        `➤ Name: <code>${name}</code>\n` +
        `➤ Phone: <code>${escapeHtml(cleanPhone)}</code>\n` +
        `➤ Password: <code>${password}</code>\n` +
        `🕒 Time: ${escapeHtml(timeIST)}\n\n` +
        `💡 <b>Referral Info:</b>\n` +
        `➤ Referral Code: <code>${refCode}</code>\n` +
        `➤ Referred By: <code>${invitedBy}</code>\n` +
        `📊 <b>Total Registered Users:</b> ${totalUsers}\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `✨ <b>Keep growing!</b> ✨`;
    } else if (eventType === 'recharge') {
      chatId = process.env.TELEGRAM_REC_CHANNEL_ID || process.env.TELEGRAM_CHANNEL_ID || process.env.TELEGRAM_CHAT_ID || '';
      const userId = escapeHtml(extra?.userId ? String(extra.userId) : cleanPhone);
      const name = escapeHtml(extra?.name ? String(extra.name) : 'Subway User');
      const gateway = escapeHtml(extra?.gateway ? String(extra.gateway) : 'WatchPay');
      const txnId = escapeHtml(extra?.orderId ? String(extra.orderId) : '-');

      text =
        `🔔 <b>Funds Added Successfully</b> 🔔\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `👤 User ID: <code>${userId}</code>\n` +
        `🙂 Name: <code>${name}</code>\n` +
        `📞 Phone: <code>${escapeHtml(cleanPhone)}</code>\n` +
        `💰 Amount: <b>₹${Number(amount || 0).toFixed(2)}</b>\n` +
        `🏦 Gateway: <b>${gateway}</b>\n` +
        `📅 Transaction ID: <code>${txnId}</code>`;
    } else if (eventType === 'withdraw') {
      chatId = process.env.TELEGRAM_WIT_CHANNEL_ID || process.env.TELEGRAM_CHANNEL_ID || process.env.TELEGRAM_CHAT_ID || '';
      const name = escapeHtml(extra?.name ? String(extra.name) : 'Subway User');
      const holder = escapeHtml(extra?.holder ? String(extra.holder) : '-');
      const ifsc = escapeHtml(extra?.ifsc ? String(extra.ifsc) : '-');
      const rawAcct = String(extra?.account || extra?.bankAccount || '').trim();
      const fullAcct = escapeHtml(rawAcct || '-');
      const totalWithdrawals = Number(extra?.totalWithdrawals || 0).toFixed(2);
      const l1Invites = Number(extra?.l1Invites || 0);

      text =
        `🚨 <b>User Withdrawal Alert</b> 🚨\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `👤 <b>User Info:</b>\n` +
        `• Name: <code>${name}</code>\n` +
        `• Number: <code>${escapeHtml(cleanPhone)}</code>\n\n` +
        `💵 <b>Withdrawal Details:</b>\n` +
        `• Amount: <b>₹${Number(amount || 0).toFixed(2)}</b>\n` +
        `• Account holder: <code>${holder}</code>\n` +
        `• Account: <code>${fullAcct}</code>\n` +
        `• IFSC: <code>${ifsc}</code>\n\n` +
        `🔢 <b>Total Withdrawals:</b> ₹${totalWithdrawals}\n` +
        `👥 <b>Level 1 Invites:</b> ${l1Invites}`;
    } else {
      return res.status(400).json({ ok: false, error: 'Unsupported eventType' });
    }

    if (!chatId) {
      return res.status(500).json({ ok: false, error: `Channel ID missing for ${eventType}` });
    }

    const tgRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });

    const data = await tgRes.json();
    if (!tgRes.ok || !data.ok) {
      return res.status(502).json({ ok: false, error: data.description || 'Telegram API error' });
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || 'Server error' });
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
