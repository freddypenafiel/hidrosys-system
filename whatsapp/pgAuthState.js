// whatsapp/pgAuthState.js - Almacenamiento persistente de sesión Baileys en PostgreSQL (Neon / Producción)
// Evita que el bot pierda la vinculación de WhatsApp cuando Render reinicia el contenedor.

const { initAuthCreds, BufferJSON, proto } = require('@whiskeysockets/baileys');

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS wa_auth_state (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
`;

async function ensureAuthTable(pool) {
    await pool.query(CREATE_TABLE_SQL);
}

async function clearPgAuthState(pool) {
    try {
        await ensureAuthTable(pool);
        await pool.query('DELETE FROM wa_auth_state');
        console.log('🧹 [WA Auth PG] Credenciales de WhatsApp eliminadas de PostgreSQL.');
    } catch (err) {
        console.warn('[WA Auth PG] No se pudo limpiar wa_auth_state:', err.message);
    }
}

async function usePgAuthState(pool) {
    await ensureAuthTable(pool);

    const writeData = async (key, data) => {
        const serialized = JSON.stringify(data, BufferJSON.replacer);
        await pool.query(
            `INSERT INTO wa_auth_state (key, value, updated_at)
             VALUES ($1, $2, CURRENT_TIMESTAMP)
             ON CONFLICT (key) DO UPDATE
               SET value = EXCLUDED.value,
                   updated_at = CURRENT_TIMESTAMP`,
            [key, serialized]
        );
    };

    const readData = async (key) => {
        const res = await pool.query('SELECT value FROM wa_auth_state WHERE key = $1', [key]);
        if (!res.rows.length) return null;
        return JSON.parse(res.rows[0].value, BufferJSON.reviver);
    };

    const removeData = async (key) => {
        await pool.query('DELETE FROM wa_auth_state WHERE key = $1', [key]);
    };

    const creds = (await readData('creds')) || initAuthCreds();

    return {
        state: {
            creds,
            keys: {
                get: async (type, ids) => {
                    const data = {};
                    if (!ids || !ids.length) return data;
                    const dbKeys = ids.map((id) => `${type}-${id}`);
                    const res = await pool.query(
                        'SELECT key, value FROM wa_auth_state WHERE key = ANY($1::text[])',
                        [dbKeys]
                    );
                    const prefix = `${type}-`;
                    for (const row of res.rows) {
                        const id = row.key.slice(prefix.length);
                        let value = JSON.parse(row.value, BufferJSON.reviver);
                        if (type === 'app-state-sync-key' && value) {
                            value = proto.Message.AppStateSyncKeyData.fromObject(value);
                        }
                        data[id] = value;
                    }
                    return data;
                },
                set: async (data) => {
                    const tasks = [];
                    for (const category of Object.keys(data)) {
                        for (const id of Object.keys(data[category])) {
                            const value = data[category][id];
                            const key = `${category}-${id}`;
                            tasks.push(value ? writeData(key, value) : removeData(key));
                        }
                    }
                    await Promise.all(tasks);
                },
            },
        },
        saveCreds: async () => {
            await writeData('creds', creds);
        },
    };
}

module.exports = { usePgAuthState, clearPgAuthState };
