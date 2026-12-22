# 🚀 Guía de Despliegue en Producción (Gratis y Permanente): Neon + Render + UptimeRobot

Esta guía deja tu sistema **HIDROSYS EC. v3.0** operativo en internet de forma **100% gratuita y sin caducidad de base de datos**, con sesión de WhatsApp persistente en PostgreSQL.

---

## PASO 1: Crear tu Base de Datos PostgreSQL Gratis para Siempre en Neon

1. Entra a **[neon.tech](https://neon.tech/)** y crea una cuenta gratis con tu GitHub o correo (no pide tarjeta).
2. Haz clic en **Create a project**:
   - **Project name:** `hidrosys-db`
   - **Postgres version:** `16` (o la última disponible)
   - **Region:** `US East (Ohio)` o `US East (N. Virginia)` (la más rápida desde Ecuador).
3. Al crearse, haz clic en **Connect** y copia la **Connection String** (empieza por `postgresql://...` y termina en `?sslmode=require`).
4. **Guarda esa URL**: será tu variable `DATABASE_URL`.

*(No necesitas ejecutar SQL manualmente: al arrancar en Render, `node db/setup.js` creará automáticamente las 7 tablas —incluyendo `wa_auth_state`—, índices, vista, trigger y los datos iniciales una sola vez sin duplicarlos).*

---

## PASO 2: Subir los Cambios de Producción a GitHub

Abre una terminal en `hidrosys-system/` y sube los cambios actualizados:
```bash
git add server.js db/ whatsapp/ public/js/main.js render.yaml .env.example .gitignore GUIA_DESPLIEGUE.md
git commit -m "feat(prod): persistencia WA en PostgreSQL (Neon), sesiones firmadas y endurecimiento"
git push origin main
```

---

## PASO 3: Desplegar en Render Conectado a Neon

1. Entra a **[render.com](https://render.com/)** con tu cuenta de GitHub.
2. Si ya tienes el servicio web `hidrosys-system` creado, abre su pestaña **Environment** (o crea uno nuevo con **New → Web Service** eligiendo tu repo `freddypenafiel/hidrosys-system`, Build Command: `npm install`, Start Command: `node db/setup.js && npm start`).
3. Configura estas **Environment Variables**:
   - `DATABASE_URL` → Pega la Connection String de **Neon** (`postgresql://...?sslmode=require`)
   - `NODE_ENV` → `production`
   - `WA_BOT_ENABLED` → `true`
   - `WA_AUTH_STORAGE` → `postgresql`
   - `SESSION_SECRET` → Una frase larga aleatoria (mín. 32 caracteres)
   - `ADMIN_USER` → `admin`
   - `ADMIN_PASS` → Tu contraseña segura de administrador
   - `EMPLOYEE_USER` → `empleado`
   - `EMPLOYEE_PASS` → Tu contraseña segura de empleado
4. Haz clic en **Save Changes / Manual Deploy**.
5. Verifica que responda bien abriendo: `https://tu-app.onrender.com/api/health` (debe devolver `"status": "ok", "db": "conectado"`).

---

## PASO 4: Vincular WhatsApp (Una sola vez, persistente en Neon)

1. Abre tu panel web administrativo: `https://tu-app.onrender.com/#admin` e inicia sesión.
2. Ve a la pestaña **WhatsApp Bot** del panel y escanea el código QR con el teléfono de Hidrosys (**Dispositivos vinculados → Vincular dispositivo**).
3. Tu sesión quedará guardada en la tabla `wa_auth_state` de **Neon**, por lo que **ya no se perderá cuando Render reinicie el servidor**.

---

## PASO 5: Mantener Activo el Servidor y el Bot (Gratis con UptimeRobot)

Para evitar que Render gratuito suspenda el contenedor tras 15 minutos sin tráfico:
1. Crea una cuenta gratuita en **[uptimerobot.com](https://uptimerobot.com/)** (o `cron-job.org`).
2. Crea un nuevo monitor **HTTP(s)**:
   - **URL:** `https://tu-app.onrender.com/api/health`
   - **Intervalo:** cada **10 minutos**.
3. Esto mantendrá el servidor despierto y el bot de WhatsApp respondiendo continuamente.
