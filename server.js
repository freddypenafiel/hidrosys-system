// server.js - API REST de HIDROSYS EC. v3.0
// Backend: Node.js + Express + PostgreSQL

const path    = require('path');
const fs      = require('fs');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const cors    = require('cors');
const crypto  = require('crypto');
const pool    = require('./db/connection');

// WhatsApp Bot (Baileys)
let waBot = null;
if (process.env.WA_BOT_ENABLED !== 'false') {
    try {
        waBot = require('./whatsapp/bot');
    } catch (err) {
        console.warn('⚠️  WhatsApp bot no disponible:', err.message);
    }
}


const app  = express();
const PORT = process.env.PORT || 3000;

// ============================================================
// MIDDLEWARES
// ============================================================
app.use(cors());
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Subida de notas de voz / audio
app.post('/api/upload-audio', async (req, res) => {
    try {
        const uploadDir = path.join(__dirname, 'public', 'uploads');
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
        }
        const filename = `audio_${Date.now()}_${Math.floor(Math.random() * 1000)}.webm`;
        const filePath = path.join(uploadDir, filename);

        const base64Data = req.body.audioBase64;
        if (base64Data) {
            const cleanBase64 = base64Data.replace(/^data:audio\/\w+;base64,/, '');
            fs.writeFileSync(filePath, Buffer.from(cleanBase64, 'base64'));
            return res.json({ success: true, url: `/uploads/${filename}`, filename });
        }

        res.json({ success: true, url: `/uploads/${filename}`, filename });
    } catch (err) {
        console.error('[Upload Audio Error]:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// Subida de comprobantes de pago e imágenes
app.post('/api/upload-image', async (req, res) => {
    try {
        const uploadDir = path.join(__dirname, 'public', 'uploads');
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
        }

        const base64Data = req.body.imageBase64;
        if (!base64Data) return res.status(400).json({ error: 'No image provided' });

        let ext = 'jpg';
        if (base64Data.includes('data:image/png')) ext = 'png';
        else if (base64Data.includes('data:image/webp')) ext = 'webp';
        else if (base64Data.includes('data:application/pdf')) ext = 'pdf';

        const filename = `receipt_${Date.now()}_${Math.floor(Math.random() * 1000)}.${ext}`;
        const filePath = path.join(uploadDir, filename);
        const cleanBase64 = base64Data.replace(/^data:[^;]+;base64,/, '');
        fs.writeFileSync(filePath, Buffer.from(cleanBase64, 'base64'));

        res.json({ success: true, url: `/uploads/${filename}`, filename });
    } catch (err) {
        console.error('[Upload Image Error]:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// Logger simple
app.use((req, res, next) => {
    if (req.path.startsWith('/api')) {
        console.log(`[${new Date().toLocaleTimeString()}] ${req.method} ${req.path}`);
    }
    next();
});

// ============================================================
// HEALTH CHECK
// ============================================================
app.get('/api/health', async (req, res) => {
    try {
        const result = await pool.query('SELECT NOW() as server_time, version() as pg_version');
        const waStatus = waBot ? waBot.getBotStatus() : null;
        res.json({
            status: 'ok',
            db: 'conectado',
            whatsapp: !waStatus ? 'deshabilitado' : (waStatus.connected ? 'conectado' : 'esperando_qr'),
            server_time: result.rows[0].server_time,
            pg_version: result.rows[0].pg_version.split(' ').slice(0,2).join(' ')
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// ============================================================
// AUTENTICACIÓN (Tokens firmados HMAC-SHA256 que sobreviven reinicios)
// ============================================================

const SESSION_SECRET = process.env.SESSION_SECRET || 'hidrosys_default_secret_change_in_prod';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 días
const revokedTokens  = new Set();

function signSessionToken(payload) {
    const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig  = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
    return `${data}.${sig}`;
}

function verifySessionToken(token) {
    if (!token || typeof token !== 'string' || revokedTokens.has(token)) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [data, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
    try {
        const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
        if (!payload.exp || Date.now() > payload.exp) return null;
        return payload;
    } catch (_) {
        return null;
    }
}

const USERS = [
    {
        username: process.env.ADMIN_USER    || 'admin',
        password: process.env.ADMIN_PASS    || 'hidrosys2026',
        role:     'admin',
        name:     'Administrador',
    },
    {
        username: process.env.EMPLOYEE_USER || 'empleado',
        password: process.env.EMPLOYEE_PASS || 'soporte123',
        role:     'admin',  // mismo nivel de acceso que admin
        name:     'Empleado Hidrosys',
    },
];

app.post('/api/login', (req, res) => {
    const { username, password } = req.body;
    const user = USERS.find(u => u.username === username && u.password === password);

    if (!user) {
        return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
    }

    const token = signSessionToken({
        username: user.username,
        name:     user.name,
        role:     user.role,
        iat:      Date.now(),
        exp:      Date.now() + SESSION_TTL_MS,
    });

    res.json({ token, name: user.name, role: user.role });
});

app.get('/api/me', (req, res) => {
    const session = verifySessionToken(req.headers['x-session-token']);
    if (!session) {
        return res.status(401).json({ error: 'No autenticado.' });
    }
    res.json({ name: session.name, role: session.role });
});

app.post('/api/logout', (req, res) => {
    const token = req.headers['x-session-token'];
    if (token) revokedTokens.add(token);
    res.json({ ok: true });
});

function requireAuth(req, res, next) {
    const token = req.headers['x-session-token'] || req.query.token;
    const session = verifySessionToken(token);
    if (!session) {
        return res.status(401).json({ error: 'No autenticado. Inicie sesión como administrador.' });
    }
    req.user = session;
    next();
}



// ============================================================
// DASHBOARD STATS
// ============================================================
app.get('/api/stats', async (req, res) => {
    try {
        const [total, pendientes, confirmadas, ingresosMes, clientes, leads] = await Promise.all([
            pool.query('SELECT COUNT(*) FROM appointments'),
            pool.query("SELECT COUNT(*) FROM appointments WHERE status IN ('Pre-agendado','Reportado')"),
            pool.query("SELECT COUNT(*) FROM appointments WHERE status = 'Confirmado' OR status = 'Confirmado por Cliente'"),
            pool.query(`
                SELECT COALESCE(SUM(payment_amount),0) as total
                FROM appointments
                WHERE payment_status IN ('Pagado','Pagado (Anticipo)')
                AND DATE_TRUNC('month', created_at) = DATE_TRUNC('month', NOW())
            `),
            pool.query('SELECT COUNT(*) FROM clients'),
            pool.query("SELECT COUNT(*) FROM leads WHERE status = 'Nuevo'"),
        ]);

        const zonas = await pool.query(`
            SELECT zone, COUNT(*) as count FROM appointments GROUP BY zone ORDER BY count DESC
        `);

        res.json({
            totalCitas:        parseInt(total.rows[0].count),
            citasPendientes:   parseInt(pendientes.rows[0].count),
            citasConfirmadas:  parseInt(confirmadas.rows[0].count),
            ingresosMes:       parseFloat(ingresosMes.rows[0].total),
            totalClientes:     parseInt(clientes.rows[0].count),
            leadsNuevos:       parseInt(leads.rows[0].count),
            citasPorZona:      zonas.rows,
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// PRODUCTOS
// ============================================================
app.get('/api/products', async (req, res) => {
    try {
        const { category, q } = req.query;
        let query = 'SELECT * FROM products WHERE active = TRUE';
        const params = [];
        if (category) { params.push(category); query += ` AND category = $${params.length}`; }
        if (q) { params.push(`%${q}%`); query += ` AND (name ILIKE $${params.length} OR description ILIKE $${params.length})`; }
        query += ' ORDER BY category, name';
        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// TÉCNICOS (Gestión Completa y Configurable)
// ============================================================
app.get('/api/technicians', async (req, res) => {
    try {
        const { all } = req.query;
        let query = 'SELECT * FROM technicians';
        if (all !== 'true') {
            query += ' WHERE active = TRUE';
        }
        query += ' ORDER BY id ASC';
        const result = await pool.query(query);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/technicians', async (req, res) => {
    try {
        const { name, specialty, zone, phone, email, avatar = '👷', active = true } = req.body;
        if (!name || !name.trim()) return res.status(400).json({ error: 'El nombre del técnico es obligatorio' });
        const result = await pool.query(
            `INSERT INTO technicians (name, specialty, zone, phone, email, avatar, active, rating)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 5.00) RETURNING *`,
            [name.trim(), specialty?.trim() || '', zone?.trim() || 'Toda la Provincia', phone?.trim() || '', email?.trim() || '', avatar || '👷', active !== false]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/technicians/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { name, specialty, zone, phone, email, avatar, rating, active } = req.body;
        const result = await pool.query(
            `UPDATE technicians SET 
                name = COALESCE($1, name),
                specialty = COALESCE($2, specialty),
                zone = COALESCE($3, zone),
                phone = COALESCE($4, phone),
                email = COALESCE($5, email),
                avatar = COALESCE($6, avatar),
                rating = COALESCE($7, rating),
                active = COALESCE($8, active)
             WHERE id = $9 RETURNING *`,
            [name, specialty, zone, phone, email, avatar, rating, active, id]
        );
        if (!result.rows.length) return res.status(404).json({ error: 'Técnico no encontrado' });
        res.json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/technicians/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const check = await pool.query('SELECT COUNT(*) FROM appointments WHERE tech_id = $1', [id]);
        const count = parseInt(check.rows[0].count);
        if (count > 0) {
            await pool.query('UPDATE technicians SET active = FALSE WHERE id = $1', [id]);
            return res.json({ message: 'Técnico desactivado para preservar historial de citas asociadas', deactivated: true });
        }
        await pool.query('DELETE FROM technicians WHERE id = $1', [id]);
        res.json({ message: 'Técnico eliminado permanentemente' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// DISPONIBILIDAD Y CONTROL DE CUPOS / HORARIOS
// ============================================================
app.get('/api/availability', async (req, res) => {
    try {
        const { date } = req.query;
        if (!date) return res.status(400).json({ error: 'Fecha requerida (date=YYYY-MM-DD)' });

        const techRes = await pool.query('SELECT COUNT(*) FROM technicians WHERE active = TRUE');
        const totalTechs = parseInt(techRes.rows[0]?.count || '4');

        const aptRes = await pool.query(
            "SELECT apt_time, COUNT(*) as booked FROM appointments WHERE apt_date = $1 AND status NOT IN ('Cancelado') GROUP BY apt_time",
            [date]
        );

        const slots = [
            { id: '1', time: '09:00', label: 'Mañana (08:00 – 12:00)' },
            { id: '2', time: '14:00', label: 'Tarde (13:00 – 17:00)' },
            { id: '3', time: '17:00', label: 'Tarde-Noche (17:00 – 19:00)' }
        ];

        const availability = slots.map(s => {
            const row = aptRes.rows.find(r => String(r.apt_time).startsWith(s.time.slice(0, 2)));
            const booked = row ? parseInt(row.booked) : 0;
            const free = Math.max(0, totalTechs - booked);
            return {
                id: s.id,
                time: s.time,
                label: s.label,
                totalTechs,
                booked,
                free,
                available: free > 0
            };
        });

        res.json({
            date,
            totalTechs,
            slots: availability
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// CLIENTES (Gestión Completa, Cédula y Configuración)
// ============================================================
app.get('/api/clients', async (req, res) => {
    try {
        const { q } = req.query;
        let query = `
            SELECT c.*, COUNT(a.id) as total_appointments,
                   MAX(a.apt_date) as last_service_date
            FROM clients c
            LEFT JOIN appointments a ON c.phone = a.client_phone
        `;
        const params = [];
        if (q && q.trim()) {
            params.push(`%${q.trim()}%`);
            query += ` WHERE c.name ILIKE $1 OR c.phone ILIKE $1 OR c.cedula ILIKE $1 OR c.email ILIKE $1`;
        }
        query += ' GROUP BY c.id ORDER BY c.created_at DESC';
        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/clients', async (req, res) => {
    try {
        const { name, phone, email, address, zone, notes, cedula } = req.body;
        if (!name || !phone) return res.status(400).json({ error: 'Nombre y teléfono son obligatorios.' });
        const result = await pool.query(
            `INSERT INTO clients (name, phone, email, address, zone, notes, cedula)
             VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (phone) DO UPDATE SET 
                name = EXCLUDED.name, 
                email = COALESCE(EXCLUDED.email, clients.email), 
                address = COALESCE(EXCLUDED.address, clients.address), 
                zone = COALESCE(EXCLUDED.zone, clients.zone), 
                notes = COALESCE(EXCLUDED.notes, clients.notes),
                cedula = COALESCE(EXCLUDED.cedula, clients.cedula)
             RETURNING *`,
            [name.trim(), phone.trim(), email?.trim() || null, address?.trim() || null, zone || null, notes?.trim() || null, cedula?.trim() || null]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/surveys', async (req, res) => {
    try {
        const { appointmentId, rating, comment, audioDuration } = req.body;
        const result = await pool.query(
            `INSERT INTO surveys (appointment_id, rating, comment, audio_duration)
             VALUES ($1,$2,$3,$4) RETURNING *`,
            [appointmentId, rating, comment, audioDuration]
        );
        // Marcar cita como calificada y enviar confirmación por WhatsApp
        if (appointmentId) {
            await pool.query('UPDATE appointments SET survey_completed = TRUE WHERE id = $1', [appointmentId]);
            if (waBot && waBot.notifySurveyReceived) {
                waBot.notifySurveyReceived(parseInt(appointmentId), parseInt(rating)).catch(err => {
                    console.error('[WA Bot] Error notificando recepción de encuesta:', err.message);
                });
            }
        }
        res.status(201).json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/clients/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { name, phone, email, address, zone, notes, cedula } = req.body;
        const result = await pool.query(
            `UPDATE clients
             SET name = COALESCE($1, name),
                 phone = COALESCE($2, phone),
                 email = COALESCE($3, email),
                 address = COALESCE($4, address),
                 zone = COALESCE($5, zone),
                 notes = COALESCE($6, notes),
                 cedula = COALESCE($7, cedula)
             WHERE id = $8
             RETURNING *`,
            [name?.trim(), phone?.trim(), email?.trim() || null, address?.trim() || null, zone, notes?.trim() || null, cedula?.trim() || null, id]
        );
        if (!result.rows.length) return res.status(404).json({ error: 'Cliente no encontrado' });
        res.json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/clients/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const cli = await pool.query('SELECT phone FROM clients WHERE id = $1', [id]);
        if (!cli.rows.length) return res.status(404).json({ error: 'Cliente no encontrado' });
        const phone = cli.rows[0].phone;
        const aptCheck = await pool.query('SELECT COUNT(*) FROM appointments WHERE client_phone = $1', [phone]);
        if (parseInt(aptCheck.rows[0].count) > 0) {
            return res.status(400).json({ error: 'No se puede eliminar este cliente porque tiene citas registradas en el historial. Puedes editar sus datos.' });
        }
        await pool.query('DELETE FROM clients WHERE id = $1', [id]);
        res.json({ message: 'Cliente eliminado exitosamente' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// VALIDACIÓN DE CLIENTE POR CÉDULA Y CÓDIGO OTP POR WHATSAPP
// ============================================================
const clientOtpStore = new Map(); // cedula -> { code, client, expires, attempts }

app.post('/api/clients/lookup-cedula', async (req, res) => {
    try {
        const { cedula } = req.body;
        if (!cedula || cedula.trim().length < 4) {
            return res.status(400).json({ error: 'Número de cédula requerido' });
        }
        const cleanCedula = cedula.trim();
        const result = await pool.query(
            `SELECT * FROM clients WHERE cedula = $1 OR phone LIKE $2 ORDER BY id DESC LIMIT 1`,
            [cleanCedula, `%${cleanCedula}%`]
        );

        if (!result.rows.length) {
            return res.json({ found: false, message: 'Cédula no encontrada en el registro previo.' });
        }

        const client = result.rows[0];
        const code = String(Math.floor(1000 + Math.random() * 9000));
        clientOtpStore.set(cleanCedula, {
            code,
            client,
            expires: Date.now() + 5 * 60 * 1000, // 5 minutos
            attempts: 0 // contador de intentos fallidos (máx 3)
        });

        // Enviar WhatsApp al celular registrado del cliente
        if (waBot && waBot.sendClientVerificationOtp) {
            waBot.sendClientVerificationOtp(client.phone, client.name, code).catch(err => {
                console.error('[WA Bot] Error enviando OTP:', err.message);
            });
        }

        const rawPhone = client.phone || '';
        const masked = rawPhone.length > 5 ? rawPhone.slice(0, 3) + '****' + rawPhone.slice(-3) : rawPhone;

        res.json({
            found: true,
            maskedPhone: masked,
            clientName: client.name,
            message: `Código de seguridad enviado al WhatsApp ${masked}`
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// REQ 1: OTP con límite máximo de 3 intentos fallidos
app.post('/api/clients/verify-otp', async (req, res) => {
    const MAX_ATTEMPTS = 3;
    try {
        const { cedula, otp } = req.body;
        if (!cedula || !otp) {
            return res.status(400).json({ error: 'Cédula y código requeridos' });
        }
        const cleanCedula = cedula.trim();
        const record = clientOtpStore.get(cleanCedula);

        if (!record) {
            return res.status(400).json({ success: false, error: 'No hay código pendiente para esta cédula o ya expiró. Solicita un nuevo código.', expired: true });
        }

        if (Date.now() > record.expires) {
            clientOtpStore.delete(cleanCedula);
            return res.status(400).json({ success: false, error: 'El código de seguridad ha expirado. Solicita uno nuevo.', expired: true });
        }

        // REQ 1: Verificar límite de intentos
        if (record.attempts >= MAX_ATTEMPTS) {
            clientOtpStore.delete(cleanCedula);
            return res.status(429).json({ success: false, blocked: true, error: '🔒 Has superado el límite de 3 intentos. Solicita un nuevo código de seguridad.' });
        }

        if (record.code !== String(otp).trim()) {
            record.attempts += 1;
            const remaining = MAX_ATTEMPTS - record.attempts;
            if (remaining <= 0) {
                clientOtpStore.delete(cleanCedula);
                return res.status(429).json({ success: false, blocked: true, error: '🔒 Has agotado los 3 intentos permitidos. Solicita un nuevo código.' });
            }
            return res.status(400).json({
                success: false,
                remainingAttempts: remaining,
                error: `❌ Código incorrecto. Te quedan ${remaining} intento${remaining !== 1 ? 's' : ''}.`
            });
        }

        // Código correcto
        const client = record.client;
        clientOtpStore.delete(cleanCedula);
        res.json({
            success: true,
            client: { name: client.name, phone: client.phone, email: client.email, address: client.address, zone: client.zone, cedula: client.cedula }
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// CITAS (APPOINTMENTS)
// ============================================================
app.get('/api/appointments', async (req, res) => {
    try {
        const { status, zone, date_from, date_to, q, limit = 50, offset = 0 } = req.query;
        let query = 'SELECT * FROM appointments_full WHERE 1=1';
        const params = [];

        if (status) { params.push(status); query += ` AND status = $${params.length}`; }
        if (zone)   { params.push(zone);   query += ` AND zone = $${params.length}`; }
        if (date_from) { params.push(date_from); query += ` AND apt_date >= $${params.length}`; }
        if (date_to)   { params.push(date_to);   query += ` AND apt_date <= $${params.length}`; }
        if (q) {
            params.push(`%${q}%`);
            query += ` AND (client_name ILIKE $${params.length} OR client_phone ILIKE $${params.length} OR service_type ILIKE $${params.length})`;
        }

        query += ` ORDER BY id DESC LIMIT $${params.length+1} OFFSET $${params.length+2}`;
        params.push(limit, offset);

        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/appointments', async (req, res) => {
    try {
        const {
            clientName, clientPhone, clientEmail, address, zone,
            serviceType, aptDate, aptTime, paymentMode, notes, channel, cedula, audioUrl
        } = req.body;

        let paymentAmount = 15.00;
        if (paymentMode && paymentMode.toLowerCase().includes('anticipo')) paymentAmount = 7.50;

        let result;
        try {
            result = await pool.query(
                `INSERT INTO appointments
                 (client_name, client_phone, client_email, address, zone, service_type,
                  apt_date, apt_time, payment_mode, payment_amount, notes, channel, audio_url, client_cedula)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
                 RETURNING *`,
                [clientName, clientPhone, clientEmail, address, zone, serviceType,
                 aptDate, aptTime, paymentMode, paymentAmount, notes, channel || 'Formulario', audioUrl || null, cedula ? String(cedula).trim() : null]
            );
        } catch (insertErr) {
            console.warn('[POST /appointments insert fallback]:', insertErr.message);
            await runMigrations();
            result = await pool.query(
                `INSERT INTO appointments
                 (client_name, client_phone, client_email, address, zone, service_type,
                  apt_date, apt_time, payment_mode, payment_amount, notes, channel, audio_url, client_cedula)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
                 RETURNING *`,
                [clientName, clientPhone, clientEmail, address, zone, serviceType,
                 aptDate, aptTime, paymentMode, paymentAmount, notes, channel || 'Formulario', audioUrl || null, cedula ? String(cedula).trim() : null]
            );
        }

        // Upsert del cliente (con cédula)
        if (clientPhone) {
            try {
                await pool.query(
                    `INSERT INTO clients (name, phone, email, address, zone, cedula)
                     VALUES ($1,$2,$3,$4,$5,$6)
                     ON CONFLICT (phone) DO UPDATE SET 
                        name = EXCLUDED.name,
                        email = COALESCE(EXCLUDED.email, clients.email),
                        address = COALESCE(EXCLUDED.address, clients.address),
                        zone = COALESCE(EXCLUDED.zone, clients.zone),
                        cedula = COALESCE(EXCLUDED.cedula, clients.cedula)`,
                    [clientName, clientPhone, clientEmail, address, zone, cedula ? String(cedula).trim() : null]
                );
            } catch (clErr) {
                console.warn('Aviso upsert cliente:', clErr.message);
            }
        }

        res.status(201).json(result.rows[0]);
    } catch (err) {
        console.error('Error POST /appointments:', err.message);
        res.status(400).json({ error: err.message });
    }
});

app.put('/api/appointments/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const fields = req.body;

        // 1. Obtener estado previo de la cita para detectar cambios reales y evitar duplicados
        const prevRes = await pool.query('SELECT * FROM appointments WHERE id = $1', [id]);
        if (!prevRes.rows.length) return res.status(404).json({ error: 'Cita no encontrada' });
        const prevApt = prevRes.rows[0];

        // REQ 4: Control de colisiones – verificar que el técnico no tenga otra cita en la misma fecha y bloque horario
        if (fields.techId && parseInt(fields.techId) !== prevApt.tech_id) {
            const newTechIdToCheck = parseInt(fields.techId);
            const colRes = await pool.query(`
                SELECT id, client_name, apt_time FROM appointments
                WHERE tech_id = $1
                  AND apt_date = $2
                  AND LEFT(apt_time::text, 2) = LEFT($3::text, 2)
                  AND status IN ('Confirmado','Conf. Cliente','Pre-agendado','Reportado')
                  AND id != $4
            `, [newTechIdToCheck, prevApt.apt_date, prevApt.apt_time, id]);

            if (colRes.rows.length > 0) {
                const conflict = colRes.rows[0];
                return res.status(409).json({
                    error: `⚠️ Conflicto de horario: Este técnico ya tiene asignada la Cita #${conflict.id} (${conflict.client_name || 'Cliente'}) para ${prevApt.apt_date} a las ${String(conflict.apt_time || '').slice(0,5)}. Selecciona otro técnico disponible o cambia el horario de la cita.`
                });
            }
        }

        // Mapear campos del frontend a columnas de la DB
        const fieldMap = {
            status:          'status',
            paymentStatus:   'payment_status',
            techId:          'tech_id',
            bank:            'bank',
            receiptNo:       'receipt_no',
            receiptImg:      'receipt_img',
            surveyCompleted: 'survey_completed',
            notes:           'notes',
        };

        const updates = [];
        const values  = [];
        Object.entries(fields).forEach(([key, val]) => {
            if (fieldMap[key] !== undefined) {
                values.push(val);
                updates.push(`${fieldMap[key]} = $${values.length}`);
            }
        });

        if (!updates.length) return res.status(400).json({ error: 'No hay campos para actualizar' });

        values.push(id);
        const result = await pool.query(
            `UPDATE appointments SET ${updates.join(', ')} WHERE id = $${values.length} RETURNING *`,
            values
        );

        if (!result.rows.length) return res.status(404).json({ error: 'Cita no encontrada' });

        const updatedApt = result.rows[0];

        // 2. Notificación al CLIENTE solo cuando pasa a Confirmado / Pagado por primera vez (evita duplicados)
        const isNowConfirmed = (updatedApt.status === 'Confirmado' || fields.status === 'Confirmado' || updatedApt.payment_status === 'Pagado' || fields.paymentStatus === 'Pagado');
        const wasAlreadyConfirmed = (prevApt.status === 'Confirmado' || prevApt.status === 'Conf. Cliente');

        if (waBot && waBot.notifyPaymentApproved && isNowConfirmed && !wasAlreadyConfirmed) {
            waBot.notifyPaymentApproved(parseInt(id)).catch(err => {
                console.error('[WA Bot] Error en notificación automática PUT /appointments/:id:', err.message);
            });
        }

        // 3. Notificación al TÉCNICO asignado: SOLO cuando la cita está Confirmada / Pagada
        const newTechId = updatedApt.tech_id;
        const prevTechId = prevApt.tech_id;
        const isAptPaidOrConfirmed = (updatedApt.status === 'Confirmado' || updatedApt.status === 'Conf. Cliente' || updatedApt.payment_status === 'Pagado' || isNowConfirmed);

        if (waBot && waBot.notifyTechnicianJobAssigned && newTechId && isAptPaidOrConfirmed) {
            if ((isNowConfirmed && !wasAlreadyConfirmed) || (newTechId !== prevTechId)) {
                waBot.notifyTechnicianJobAssigned(parseInt(id), parseInt(newTechId)).catch(err => {
                    console.error('[WA Bot] Error notificando al técnico asignado:', err.message);
                });
            }
        }

        // 4. Si el estado se actualiza a Terminado, enviar automáticamente mensaje de conclusión y encuesta CSAT
        if (waBot && waBot.notifyServiceCompleted && (updatedApt.status === 'Terminado' || fields.status === 'Terminado') && prevApt.status !== 'Terminado') {
            waBot.notifyServiceCompleted(parseInt(id)).catch(err => {
                console.error('[WA Bot] Error enviando encuesta de servicio completado:', err.message);
            });
        }

        // 5. Si se envía reporte de pago desde la web o cliente
        if (waBot && waBot.notifyPaymentReported && (fields.bank || fields.receiptNo || fields.status === 'Reportado') && prevApt.status === 'Pre-agendado') {
            waBot.notifyPaymentReported(parseInt(id), fields.bank, fields.receiptNo).catch(err => {
                console.error('[WA Bot] Error en notificación de reporte de pago:', err.message);
            });
        }

        res.json(updatedApt);
    } catch (err) {
        // AUTO-SANADO: Si falla por el límite VARCHAR(255) en receipt_img,
        // convertir la columna a TEXT y reintentar la misma operación
        if (err.message && err.message.includes('character varying(255)')) {
            try {
                console.warn('[DB] receipt_img aún es VARCHAR(255). Convirtiendo a TEXT y reintentando...');
                await pool.query('ALTER TABLE appointments ALTER COLUMN receipt_img TYPE TEXT');
                await pool.query('ALTER TABLE appointments ALTER COLUMN notes TYPE TEXT');
                console.log('[DB] ✅ Columna receipt_img convertida a TEXT exitosamente.');

                // Reintentar la actualización original
                const { id } = req.params;
                const fields = req.body;
                const fieldMap = { status:'status', paymentStatus:'payment_status', techId:'tech_id', bank:'bank', receiptNo:'receipt_no', receiptImg:'receipt_img', surveyCompleted:'survey_completed', notes:'notes' };
                const updates = []; const values = [];
                Object.entries(fields).forEach(([key, val]) => {
                    if (fieldMap[key] !== undefined) { values.push(val); updates.push(`${fieldMap[key]} = $${values.length}`); }
                });
                if (updates.length) {
                    values.push(id);
                    const retryResult = await pool.query(
                        `UPDATE appointments SET ${updates.join(', ')} WHERE id = $${values.length} RETURNING *`, values
                    );
                    if (retryResult.rows.length) {
                        return res.json(retryResult.rows[0]);
                    }
                }
            } catch (retryErr) {
                console.error('[DB] Error en auto-sanado:', retryErr.message);
                return res.status(500).json({ error: 'Error interno al guardar. Intenta de nuevo.' });
            }
        }
        res.status(500).json({ error: err.message });
    }
});

// Endpoint para consultar citas pendientes de pago (Búsqueda por Cédula, Teléfono o ID)
app.get('/api/appointments/pending-payment', async (req, res) => {
    try {
        const { q } = req.query;
        let query = `
            SELECT a.*, c.cedula, c.phone as client_registered_phone
            FROM appointments a
            LEFT JOIN clients c ON (a.client_phone = c.phone OR RIGHT(a.client_phone, 9) = RIGHT(c.phone, 9))
            WHERE a.status = 'Pre-agendado' AND (a.receipt_no IS NULL OR a.receipt_no = 'null' OR a.receipt_no = '')
        `;
        const params = [];
        if (q && q.trim()) {
            const rawQ = q.trim();
            const cleanDigits = rawQ.replace(/\D/g, '');
            params.push(`%${rawQ}%`);
            params.push(`%${cleanDigits}%`);
            query += ` AND (
                a.client_phone ILIKE $1 
                OR a.client_name ILIKE $1 
                OR c.cedula ILIKE $1 
                OR c.phone ILIKE $1 
                OR ($2 != '%%' AND RIGHT(a.client_phone, 9) LIKE $2)
                OR ($2 != '%%' AND c.cedula LIKE $2)
                OR CAST(a.id AS TEXT) = $1
            )`;
        }
        query += ' ORDER BY a.id DESC LIMIT 20';
        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Endpoint para consultar citas completadas pendientes de encuesta (Búsqueda por Cédula, Teléfono o ID)
app.get('/api/appointments/pending-survey', async (req, res) => {
    try {
        const { q } = req.query;
        let query = `
            SELECT a.*, c.cedula, t.name as tech_name
            FROM appointments a
            LEFT JOIN clients c ON (a.client_phone = c.phone OR RIGHT(a.client_phone, 9) = RIGHT(c.phone, 9))
            LEFT JOIN technicians t ON a.tech_id = t.id
            WHERE a.status = 'Terminado' AND (a.survey_completed = FALSE OR a.survey_completed IS NULL)
        `;
        const params = [];
        if (q && q.trim()) {
            const rawQ = q.trim();
            const cleanDigits = rawQ.replace(/\D/g, '');
            params.push(`%${rawQ}%`);
            params.push(`%${cleanDigits}%`);
            query += ` AND (
                a.client_phone ILIKE $1 
                OR a.client_name ILIKE $1 
                OR c.cedula ILIKE $1 
                OR c.phone ILIKE $1 
                OR ($2 != '%%' AND RIGHT(a.client_phone, 9) LIKE $2)
                OR ($2 != '%%' AND c.cedula LIKE $2)
                OR CAST(a.id AS TEXT) = $1
            )`;
        }
        query += ' ORDER BY a.id DESC LIMIT 20';
        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/appointments/:id', async (req, res) => {
    try {
        await pool.query('DELETE FROM appointments WHERE id = $1', [req.params.id]);
        res.json({ message: 'Cita eliminada' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// REQ 3+4: TÉCNICOS DISPONIBLES POR ZONA (SIN COLISIONES DE HORARIO)
// ============================================================
app.get('/api/technicians/available', async (req, res) => {
    try {
        const { zone, date, time } = req.query;
        if (!zone || !date || !time) {
            return res.status(400).json({ error: 'Se requieren zona, fecha y hora.' });
        }
        const hourBlock = String(time).slice(0, 2); // Extrae la hora "HH" del string HH:MM
        const zoneBase = zone.split(' - ')[0]; // Solo el cantón base

        const result = await pool.query(`
            SELECT t.*,
                   COALESCE(busy.cnt, 0) AS citas_en_horario
            FROM technicians t
            LEFT JOIN (
                SELECT tech_id, COUNT(*) as cnt
                FROM appointments
                WHERE apt_date = $1
                  AND LEFT(apt_time::text, 2) = $2
                  AND status IN ('Confirmado','Conf. Cliente','Pre-agendado','Reportado')
                GROUP BY tech_id
            ) busy ON busy.tech_id = t.id
            WHERE t.active = TRUE
            ORDER BY
                (t.zone ILIKE $3 OR t.zone = 'Toda la Provincia') DESC,
                COALESCE(busy.cnt, 0) ASC,
                t.name ASC
        `, [date, hourBlock, `%${zoneBase}%`]);

        const techs = result.rows.map(t => ({
            id: t.id, name: t.name, specialty: t.specialty, zone: t.zone,
            phone: t.phone, avatar: t.avatar || '👨‍🔧', active: t.active,
            citas_en_horario: parseInt(t.citas_en_horario) || 0,
            disponible: parseInt(t.citas_en_horario) === 0,
            in_zone: t.zone && (t.zone.toLowerCase().includes(zoneBase.toLowerCase()) || t.zone === 'Toda la Provincia')
        }));

        res.json(techs);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// ============================================================
// LEADS
// ============================================================
app.get('/api/leads', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM leads ORDER BY created_at DESC');
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/leads', async (req, res) => {
    try {
        const { name, phone, email, address, details, source } = req.body;
        const result = await pool.query(
            `INSERT INTO leads (name, phone, email, address, details, source)
             VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
            [name, phone, email, address, details, source || 'Web']
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/leads/:id', async (req, res) => {
    try {
        const { status } = req.body;
        const result = await pool.query(
            'UPDATE leads SET status = $1 WHERE id = $2 RETURNING *',
            [status, req.params.id]
        );
        res.json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Convertir lead a cliente
app.post('/api/leads/:id/convert', async (req, res) => {
    try {
        const lead = await pool.query('SELECT * FROM leads WHERE id = $1', [req.params.id]);
        if (!lead.rows.length) return res.status(404).json({ error: 'Lead no encontrado' });

        const l = lead.rows[0];
        const client = await pool.query(
            `INSERT INTO clients (name, phone, email, address)
             VALUES ($1,$2,$3,$4)
             ON CONFLICT (phone) DO UPDATE SET name=EXCLUDED.name RETURNING *`,
            [l.name, l.phone, l.email, l.address]
        );

        await pool.query("UPDATE leads SET status = 'Convertido' WHERE id = $1", [req.params.id]);
        res.json({ client: client.rows[0], lead: { ...l, status: 'Convertido' } });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// ENCUESTAS
// ============================================================
app.get('/api/surveys', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT s.*, a.client_name, a.service_type, a.zone, a.apt_date,
                   t.name as tech_name
            FROM surveys s
            LEFT JOIN appointments a ON s.appointment_id = a.id
            LEFT JOIN technicians t ON a.tech_id = t.id
            ORDER BY s.created_at DESC
        `);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// WHATSAPP – Endpoints de control (protegidos para producción)
// ============================================================
app.get('/wa-qr', (req, res) => {
    const session = verifySessionToken(req.headers['x-session-token'] || req.query.token);
    if (!session) {
        return res.status(401).send(`
            <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; height:100vh; font-family:sans-serif; background:#f0f2f5;">
                <div style="background:white; padding:32px; border-radius:14px; box-shadow:0 6px 20px rgba(0,0,0,0.12); text-align:center; max-width:420px;">
                    <h2 style="color:#0f2744; margin-bottom:10px;">Acceso Restringido 🔒</h2>
                    <p style="color:#475569; font-size:14px; margin-bottom:20px; line-height:1.5;">Por seguridad, el código QR de vinculación de WhatsApp solo está disponible dentro del Panel Administrativo autenticado.</p>
                    <a href="/#admin" style="display:inline-block; background:#0284c7; color:white; text-decoration:none; padding:10px 22px; border-radius:8px; font-weight:bold;">Ir al Panel Administrativo</a>
                </div>
            </div>
        `);
    }
    if (!waBot) return res.send('<h1>WhatsApp bot no está habilitado en las variables de entorno</h1>');
    const status = waBot.getBotStatus();
    if (status.connected) {
        return res.send(`
            <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; height:100vh; font-family:sans-serif; background:#f0f2f5;">
                <div style="background:white; padding:30px; border-radius:12px; box-shadow:0 4px 12px rgba(0,0,0,0.15); text-align:center;">
                    <h2 style="color:#075e54; margin-bottom:10px;">¡WhatsApp ya está conectado! ✅</h2>
                    <p style="color:#667781; font-size:14px; margin-bottom:20px;">Número conectado: +${status.phone || ''}</p>
                    <button onclick="window.close()" style="background:#075e54; color:white; border:none; padding:10px 20px; border-radius:6px; cursor:pointer; font-weight:bold;">Cerrar Ventana</button>
                </div>
            </div>
        `);
    }
    const qrData = waBot.getLastQr();
    if (!qrData) {
        return res.send(`
            <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; height:100vh; font-family:sans-serif; background:#f0f2f5;">
                <div style="background:white; padding:30px; border-radius:12px; box-shadow:0 4px 12px rgba(0,0,0,0.15); text-align:center;">
                    <h2 style="color:#e53e3e; margin-bottom:10px;">Generando código QR...</h2>
                    <p style="color:#667781; font-size:14px; margin-bottom:20px;">Por favor espera y recarga la página en unos segundos.</p>
                    <button onclick="location.reload()" style="background:#1976d2; color:white; border:none; padding:10px 20px; border-radius:6px; cursor:pointer; font-weight:bold;">🔄 Recargar Página</button>
                </div>
            </div>
        `);
    }
    const qrImageUrl = `https://api.qrserver.com/v1/create-qr-code/?size=350x350&data=${encodeURIComponent(qrData)}`;
    res.send(`
        <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; height:100vh; font-family:sans-serif; background:#f0f2f5;">
            <div style="background:white; padding:40px; border-radius:18px; box-shadow:0 12px 40px rgba(0,0,0,0.12); text-align:center; max-width:420px; margin:20px;">
                <h2 style="color:#075e54; margin-bottom:8px; font-weight:bold; font-size:24px;">Vincular WhatsApp 💧</h2>
                <p style="color:#667781; font-size:14px; margin-bottom:24px; line-height:1.4;">Abre WhatsApp en tu teléfono -> Dispositivos vinculados -> Vincular un dispositivo y escanea este código:</p>
                <div style="background:#f8f9fa; padding:16px; border-radius:12px; display:inline-block; border:1px solid #e9ecef;">
                    <img src="${qrImageUrl}" alt="WhatsApp QR Code" style="display:block; width:300px; height:300px;"/>
                </div>
                <p style="margin-top:20px; font-size:12px; color:#a0aec0; line-height:1.4;">El código QR se actualiza cada 20 segundos automáticamente.<br>Recarga si no se vincula.</p>
                <button onclick="location.reload()" style="background:#edf2f7; color:#4a5568; border:none; padding:8px 16px; border-radius:6px; cursor:pointer; font-size:12px; font-weight:bold; margin-top:16px;">🔄 Actualizar QR Manualmente</button>
            </div>
        </div>
    `);
});

app.get('/api/wa/status', async (req, res) => {
    const configuredPhone = await getCorporateWhatsAppPhone();
    if (!waBot) return res.json({ enabled: false, connected: false, configuredPhone });
    const status = waBot.getBotStatus();
    const isAdmin = Boolean(verifySessionToken(req.headers['x-session-token']));
    res.json({
        enabled: true,
        connected: status.connected,
        phone: status.phone,
        configuredPhone,
        storage: status.storage,
        qr: isAdmin ? status.qr : null,
    });
});

// ============================================================
// CONFIGURACIÓN GLOBAL (Número corporativo de WhatsApp dinámico)
// ============================================================
function normalizeCorporatePhone(raw) {
    let digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return null;
    if (digits.length === 10 && digits.startsWith('0')) {
        digits = '593' + digits.slice(1);
    } else if (digits.length === 9 && digits.startsWith('9')) {
        digits = '593' + digits;
    }
    if (digits.length < 10 || digits.length > 15) return null;
    return digits;
}

async function getCorporateWhatsAppPhone() {
    try {
        const res = await pool.query("SELECT value FROM app_settings WHERE key = 'whatsapp_phone'");
        if (res.rows.length && res.rows[0].value) return res.rows[0].value;
    } catch (_) {}
    return process.env.WA_OFFICIAL_PHONE || '593968245633';
}

app.get('/api/settings/whatsapp', async (req, res) => {
    const phone = await getCorporateWhatsAppPhone();
    res.json({ phone });
});

app.put('/api/settings/whatsapp', requireAuth, async (req, res) => {
    try {
        const cleanPhone = normalizeCorporatePhone(req.body?.phone);
        if (!cleanPhone) {
            return res.status(400).json({ error: 'Número inválido. Ingresa un número válido (ej: 0968245633 o +593968245633).' });
        }
        await pool.query(
            `INSERT INTO app_settings (key, value, updated_at)
             VALUES ('whatsapp_phone', $1, CURRENT_TIMESTAMP)
             ON CONFLICT (key) DO UPDATE
               SET value = EXCLUDED.value,
                   updated_at = CURRENT_TIMESTAMP`,
            [cleanPhone]
        );
        res.json({ ok: true, phone: cleanPhone });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/wa/restart', requireAuth, async (req, res) => {
    if (!waBot) return res.status(400).json({ success: false, error: 'Bot de WhatsApp no habilitado' });
    try {
        await waBot.restartWhatsAppBot();
        res.json({ success: true, message: 'Reinicio iniciado. Generando nuevo código QR...' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Endpoint administrativo para pruebas de envío manual
app.get('/api/wa/test-send', requireAuth, async (req, res) => {
    const { phone, text } = req.query;
    if (!waBot) return res.json({ error: 'Bot no habilitado' });
    if (!phone) return res.json({ error: 'Falta el parámetro phone' });
    try {
        const success = await waBot.sendMessage(phone, text || 'Prueba de conexión Hidrosys');
        res.json({ success });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Llamado automáticamente cuando el admin aprueba un pago
app.post('/api/wa/notify/:aptId', requireAuth, async (req, res) => {
    const { aptId } = req.params;
    if (!waBot) return res.json({ sent: false, reason: 'Bot no habilitado' });
    try {
        const sent = await waBot.notifyPaymentApproved(parseInt(aptId));
        res.json({ sent });
    } catch (err) {
        res.status(500).json({ sent: false, error: err.message });
    }
});

// ============================================================
// FRONTEND (SPA)
// ============================================================
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ============================================================
async function runMigrations() {
    try {
        console.log('🔄 Ejecutando migraciones de base de datos...');
        await pool.query('ALTER TABLE appointments ADD COLUMN IF NOT EXISTS audio_url TEXT');
        await pool.query('ALTER TABLE appointments ADD COLUMN IF NOT EXISTS client_cedula VARCHAR(20)');
        await pool.query('ALTER TABLE appointments ADD COLUMN IF NOT EXISTS receipt_img TEXT');
        await pool.query('ALTER TABLE appointments ADD COLUMN IF NOT EXISTS receipt_no VARCHAR(100)');
        await pool.query('ALTER TABLE appointments ADD COLUMN IF NOT EXISTS bank VARCHAR(100)');
        await pool.query('ALTER TABLE appointments ADD COLUMN IF NOT EXISTS wa_sender VARCHAR(50)');
        await pool.query('ALTER TABLE appointments ADD COLUMN IF NOT EXISTS client_phone_jid VARCHAR(100)');
        await pool.query('ALTER TABLE clients ADD COLUMN IF NOT EXISTS cedula VARCHAR(20)');
        await pool.query(`
            CREATE TABLE IF NOT EXISTS wa_auth_state (
                key        TEXT PRIMARY KEY,
                value      TEXT NOT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS app_settings (
                key        TEXT PRIMARY KEY,
                value      TEXT NOT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);
        await pool.query(`
            INSERT INTO app_settings (key, value)
            VALUES ('whatsapp_phone', '593968245633')
            ON CONFLICT (key) DO NOTHING
        `);

        // CRÍTICO: Asegurar que receipt_img sea TEXT (no VARCHAR(255)) para almacenar base64
        // Si la columna ya existe como VARCHAR(255), este comando la convierte a TEXT
        try {
            await pool.query('ALTER TABLE appointments ALTER COLUMN receipt_img TYPE TEXT');
            console.log('✅ Columna receipt_img convertida a TEXT correctamente.');
        } catch (e) {
            // Si falla (ya es TEXT o columna no existe), ignorar
            if (!e.message.includes('does not exist')) {
                console.warn('[DB Migration] receipt_img ya es TEXT o no existe:', e.message);
            }
        }
        // Asegurar que notes también sea TEXT
        try {
            await pool.query('ALTER TABLE appointments ALTER COLUMN notes TYPE TEXT');
        } catch (e) { /* ya es TEXT */ }

        console.log('✅ Migraciones de DB completadas con éxito.\n');

        try {
            await pool.query(`
                DELETE FROM technicians WHERE id NOT IN (
                    SELECT MIN(id) FROM technicians GROUP BY LOWER(TRIM(name))
                );
            `);
            await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_technicians_unique_name ON technicians (LOWER(TRIM(name)));`);
        } catch (e) {
            console.warn('[DB Migration] Aviso índice técnicos:', e.message);
        }

    } catch (err) {
        console.error('⚠️ Error ejecutando migraciones:', err.message);
    }
}

// ============================================================
// INICIO DEL SERVIDOR
// ============================================================
app.listen(PORT, async () => {
    console.log('\n╔════════════════════════════════════════╗');
    console.log('║   HIDROSYS EC. - Sistema v3.0          ║');
    console.log('╚════════════════════════════════════════╝\n');
    console.log(`🌐 Servidor corriendo en: http://localhost:${PORT}`);

    // Verificar conexión a DB y ejecutar migraciones básicas
    try {
        const r = await pool.query('SELECT NOW()');
        console.log(`✅ PostgreSQL conectado: ${r.rows[0].now}`);
        await runMigrations();
    } catch (err) {
        console.error(`❌ PostgreSQL NO conectado o error en migración: ${err.message}`);
        console.error('   Verifica tu archivo .env y que PostgreSQL esté corriendo\n');
    }

    // Iniciar bot de WhatsApp
    if (waBot) {
        setTimeout(() => {
            waBot.startWhatsAppBot().catch(err => {
                console.error('❌ Error iniciando WhatsApp bot:', err.message);
            });
        }, 2000); // 2s de espera para que el servidor esté listo
    }

    // ============================================================
    // SERVICIO AUTOMÁTICO DE RECORDATORIOS DE CITAS (CRON)
    // ============================================================
    const remindersSent = new Set();
    async function checkAutomatedReminders() {
        try {
            if (!waBot || !waBot.notifyAppointmentReminder) return;
            const todayStr = new Date().toISOString().split('T')[0];
            const res = await pool.query(
                `SELECT id, apt_date, status, client_name, client_phone
                 FROM appointments
                 WHERE apt_date >= CURRENT_DATE AND apt_date <= CURRENT_DATE + INTERVAL '1 day'
                   AND status IN ('Confirmado', 'Conf. Cliente', 'Agendado')`
            );

            for (const apt of res.rows) {
                const reminderKey = `${apt.id}_${todayStr}`;
                if (!remindersSent.has(reminderKey)) {
                    console.log(`[Auto-Reminder] ⏰ Enviando recordatorio automático para cita #${apt.id} (${apt.client_name})...`);
                    await waBot.notifyAppointmentReminder(apt.id);
                    remindersSent.add(reminderKey);
                }
            }
        } catch (err) {
            console.error('[Auto-Reminder] Error en recordatorios automáticos:', err.message);
        }
    }

    // Chequeo periódico cada 30 minutos y primera ejecución a los 25 segundos
    setInterval(checkAutomatedReminders, 30 * 60 * 1000);
    setTimeout(checkAutomatedReminders, 25000);
});
