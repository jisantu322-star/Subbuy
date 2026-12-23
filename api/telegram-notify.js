module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    if (!token || !chatId) {
      return res.status(200).json({ ok: false, skipped: 'Telegram env not configured' });
    }
    const { eventType, phone, amount, extra = {} } = req.body || {};
    const lines = [
      `⚡ *Subway Alert: ${String(eventType || 'event').toUpperCase()}*`,
      phone ? `📱 User: ${phone}` : '',
      amount ? `💰 Amount: ₹${Number(amount).toLocaleString('en-IN')}` : '',
      extra.orderId ? `🧾 Order: ${extra.orderId}` : '',
      extra.status ? `📌 Status: ${extra.status}` : '',
      extra.date ? `🕒 Time: ${extra.date}` : '',
    ].filter(Boolean);

    const tgRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: lines.join('\n'),
        parse_mode: 'Markdown',
      }),
    });
    const data = await tgRes.json();
    return res.status(tgRes.ok ? 200 : 502).json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
