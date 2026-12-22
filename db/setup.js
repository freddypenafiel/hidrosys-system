// db/setup.js - Script idempotente para crear tablas y cargar datos iniciales
// Compatible con DATABASE_URL (Neon / Render / producción) y PostgreSQL local.
// Uso: node db/setup.js

const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

async function setup() {
    console.log('\n🚀 HIDROSYS - Configuración de Base de Datos\n');

    // Preferir conexión directa (DATABASE_URL_UNPOOLED) para migraciones DDL en Neon
    const migrationUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
    const hasDatabaseUrl = Boolean(migrationUrl);
    const dbName = process.env.DB_NAME || 'hidrosys_db';
    const isRemote = hasDatabaseUrl || (
        process.env.DB_HOST &&
        process.env.DB_HOST !== 'localhost' &&
        process.env.DB_HOST !== '127.0.0.1'
    );

    // 1. Solo en desarrollo local sin DATABASE_URL: intentar crear la DB si no existe
    if (!isRemote) {
        try {
            const adminClient = new Client({
                host:     process.env.DB_HOST || 'localhost',
                port:     parseInt(process.env.DB_PORT || '5432'),
                database: 'postgres',
                user:     process.env.DB_USER || 'postgres',
                password: process.env.DB_PASSWORD || 'postgres',
            });
            await adminClient.connect();
            const exists = await adminClient.query(
                `SELECT 1 FROM pg_database WHERE datname = $1`, [dbName]
            );
            if (!exists.rows.length) {
                await adminClient.query(`CREATE DATABASE ${dbName}`);
                console.log(`✅ Base de datos "${dbName}" creada exitosamente`);
            }
            await adminClient.end();
        } catch (err) {
            console.log('ℹ️ Omitiendo creación local de base de datos:', err.message);
        }
    }

    // 2. Conectar a Neon / producción (DATABASE_URL_UNPOOLED o DATABASE_URL) o DB local y aplicar schema + seed idempotente
    const clientConfig = hasDatabaseUrl
        ? {
            connectionString: migrationUrl,
            ssl: { rejectUnauthorized: false },
            connectionTimeoutMillis: 15000,
        }
        : {
            host:     process.env.DB_HOST || 'localhost',
            port:     parseInt(process.env.DB_PORT || '5432'),
            database: dbName,
            user:     process.env.DB_USER || 'postgres',
            password: process.env.DB_PASSWORD || 'postgres',
            ssl: isRemote ? { rejectUnauthorized: false } : false,
            connectionTimeoutMillis: 15000,
        };

    const appClient = new Client(clientConfig);
    try {
        await appClient.connect();
        console.log(hasDatabaseUrl
            ? '✅ Conectado a PostgreSQL en la nube (DATABASE_URL / Neon)'
            : '✅ Conectado a la base de datos local');

        const schemaSQL = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
        await appClient.query(schemaSQL);
        console.log('✅ Esquema de tablas (incluyendo wa_auth_state) verificado/creado');

        // Semilla idempotente: solo insertar datos iniciales si el catálogo está vacío
        const countRes = await appClient.query('SELECT COUNT(*)::int AS total FROM products');
        if (countRes.rows[0].total === 0) {
            const seedSQL = fs.readFileSync(path.join(__dirname, 'seed.sql'), 'utf8');
            await appClient.query(seedSQL);
            console.log('✅ Datos iniciales cargados (primera inicialización)');
        } else {
            console.log(`ℹ️ Datos ya existentes (${countRes.rows[0].total} productos). Omitiendo seed para evitar duplicados.`);
        }

        await appClient.end();
        console.log('\n🎉 ¡Base de datos configurada con éxito!\n');
    } catch (err) {
        console.error('\n❌ Error en configuración de base de datos:', err.message);
        try { await appClient.end(); } catch (_) {}
        process.exitCode = 1;
    }
}

setup();
