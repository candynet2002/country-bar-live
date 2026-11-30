const http = require('http');
const fs = require('fs');
const path = require('path');
const { TikTokLiveConnection, WebcastEvent, ControlEvent } = require('tiktok-live-connector');
const WebSocket = require('ws');

// ใช้พอร์ตจากระบบออนไลน์ (หรือ 3000 ถ้ารันในเครื่อง)
const PORT = process.env.PORT || 3000;

// 1. สร้าง Web Server เปิดไฟล์ live.html
const server = http.createServer((req, res) => {
    let filePath = path.join(__dirname, req.url === '/' ? 'live.html' : req.url);
    fs.readFile(filePath, (err, content) => {
        if (err) {
            res.writeHead(404);
            res.end('File not found');
            return;
        }
        let ext = path.extname(filePath);
        let contentType = ext === '.png' ? 'image/png' : (ext === '.jpg' ? 'image/jpeg' : 'text/html; charset=utf-8');
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(content);
    });
});

// 2. ผูก WebSocket เข้ากับ Web Server ตัวเดียวกัน (เพื่อให้ใช้ได้ทั้งบนมือถือและคอม)
const wss = new WebSocket.Server({ server });
let clients = [];
let tiktok = null;
let currentUsername = "";
let retryTimer = null;

function broadcast(event, data) {
    const payload = JSON.stringify({ event, data });
    clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(payload);
        }
    });
}

function extractUser(data) {
    const u = data.user || data;
    return {
        uniqueId: u.uniqueId || u.displayId || String(u.userId || Math.random()),
        nickname: u.nickname || u.uniqueId || 'ลูกค้า',
        profilePictureUrl: (u.avatarThumb && u.avatarThumb.urlList && u.avatarThumb.urlList[0]) || u.profilePictureUrl || ''
    };
}

function startTikTokConnection(username) {
    if (retryTimer) clearTimeout(retryTimer);
    if (tiktok) {
        try { tiktok.disconnect(); } catch (e) {}
    }

    currentUsername = username.replace('@', '').trim();
    if (!currentUsername) return;

    console.log(`⏳ กำลังเชื่อมต่อกับไลฟ์สดของ @${currentUsername} ...`);
    broadcast('status', { msg: `⏳ กำลังเชื่อมต่อ @${currentUsername}...`, color: '#fbbf24' });

    tiktok = new TikTokLiveConnection(currentUsername, {});

    tiktok.connect().then(state => {
        console.log(`🎉 เชื่อมต่อห้องไลฟ์ @${currentUsername} สำเร็จแล้ว!`);
        broadcast('status', { msg: `🟢 เชื่อมต่อ @${currentUsername} สำเร็จ!`, color: '#4ade80' });
    }).catch(err => {
        const errMsg = err.message || 'ไม่พบไลฟ์สด';
        console.log(`❌ เชื่อมต่อ @${currentUsername} ไม่สำเร็จ (${errMsg}) ลองใหม่ใน 10 วินาที...`);
        broadcast('status', { msg: `🔴 ยังไม่พบไลฟ์ (${errMsg})`, color: '#f87171' });
        retryTimer = setTimeout(() => startTikTokConnection(currentUsername), 10000);
    });

    tiktok.on(ControlEvent.ERROR, () => {});

    tiktok.on(WebcastEvent.MEMBER, data => {
        const user = extractUser(data);
        broadcast('member', user);
    });

    tiktok.on(WebcastEvent.CHAT, data => {
        const user = extractUser(data);
        const comment = data.comment || data.content || '';
        broadcast('chat', { ...user, comment });
    });

    tiktok.on(WebcastEvent.GIFT, data => {
        if (data.giftType !== 1 || data.repeatEnd) {
            const user = extractUser(data);
            broadcast('gift', { ...user, giftType: data.giftType, repeatEnd: data.repeatEnd });
        }
    });

    // 1. ดักจับกรณี TikTok ส่งสัญญาณแจ้งเตือนคนออกจากห้องโดยตรง (ถ้ามี)
    tiktok.on(WebcastEvent.SOCIAL, data => {
        if (data && (data.displayType === 'pm_mt_msg_viewer_leave' || data.action === 'leave')) {
            const user = extractUser(data);
            broadcast('leave', user);
        }
    });

    // 2. เช็กจากข้อมูลจำนวนคนดูและรายชื่อผู้ออนไลน์ปัจจุบันจาก TikTok
    tiktok.on(WebcastEvent.ROOM_USER, data => {
        if (!data) return;
        const viewerCount = typeof data.viewerCount === 'number' ? data.viewerCount : -1;
        const activeIds = Array.isArray(data.ranksList)
            ? data.ranksList.map(r => extractUser(r).uniqueId)
            : [];

        broadcast('room_users', {
            viewerCount: viewerCount,
            activeIds: activeIds
        });
    });
    }

wss.on('connection', (ws) => {
    clients.push(ws);
    ws.on('message', (message) => {
        try {
            const req = JSON.parse(message);
            if (req.action === 'connect' && req.username) {
                startTikTokConnection(req.username);
            }
        } catch (e) {}
    });

    ws.on('close', () => {
        clients = clients.filter(c => c !== ws);
    });
});

server.listen(PORT, () => {
    console.log(`✅ ระบบออนไลน์พร้อมใช้งานที่พอร์ต ${PORT}`);
});
