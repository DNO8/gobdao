# ChileDAO-Gob

Registro público on-chain de participación para **ChileDAO** desplegado en **Solana Devnet**. Convierte la asistencia real a las reuniones semanales de los martes en Discord en poder de voto público y verificable, reemplazando planillas editables por un padrón transparente.

## Dirección del programa (Solana Devnet)

- **Program ID**: `3CzP43JJapeqoHJrHdYcvhRAYGNPrxu4QLuTcgSt3ExL`
- **Red**: `devnet` (`https://api.devnet.solana.com`)
- **Framework Anchor**: `@coral-xyz/anchor` fijado en `0.29.0` (IDL formato clásico)

## ¿Qué hace la aplicación?

1. **Inicio y ¿Cómo funciona?**: Presenta el propósito del registro público en tres pasos claros, cifras globales del padrón y acceso para conectar una cuenta mediante Phantom.
2. **Panel del admin** *(visible únicamente si la cuenta conectada coincide con `Config.admin`)*:
   - Permite ingresar la dirección pública de un participante y ejecutar la instrucción `recordAttendance(wallet)` para crear su cuenta `Attendance` (PDA con seed `"attendance"` + pubkey) o incrementar su contador `u64` en `+1`.
   - Muestra confirmaciones o errores en español claro y mantiene un historial de las marcas realizadas en la sesión.
   - Si el programa aún no ha sido inicializado (`Config` inexistente), ofrece el botón **Inicializar registro** para ejecutar `initialize` una única vez.
3. **Mi participación**: Muestra las asistencias acumuladas, el poder de voto (`1 asistencia = 1 voto` y porcentaje respecto al total) y la posición en el padrón de la cuenta conectada.
4. **Ranking público**: Lista todas las cuentas `Attendance` ordenadas por contador (`BN`) descendente, con buscador por dirección, botón de actualización y tarjeta destacada en la parte superior para la cuenta conectada.

## Cómo probarla localmente

1. Instala las dependencias:
   ```bash
   npm install
   ```
2. Inicia el servidor de desarrollo:
   ```bash
   npm run dev
   ```
3. Configura **Phantom** en modo **Devnet**:
   - Abre Phantom → *Configuración* → *Configuración de desarrollador* → activa **Modo Testnet** y selecciona **Solana Devnet**.
   - Si necesitas SOL de prueba para firmar instrucciones como administrador, usa `solana airdrop 1 <TU_CUENTA> --url devnet` o un faucet de devnet.
4. Conecta tu cuenta en la app:
   - Si eres el administrador configurado en `Config`, verás el **Panel del admin** para marcar asistencias ingresando cualquier dirección pública válida de Solana.
   - Cualquier otro usuario puede revisar su participación y consultar el **Ranking público** incluso sin conectar cuenta.

## Estructura mínima de archivos

- `package.json`: dependencias con `@coral-xyz/anchor` fijado en `"0.29.0"` exacto y adaptadores de Phantom para Solana.
- `vite.config.ts`: configuración Vite con `global: 'globalThis'` para compatibilidad en navegador.
- `index.html`: título, metadatos y tipografías (`Plus Jakarta Sans`, `Public Sans`, `JetBrains Mono`).
- `src/index.css`: estilos base Tailwind v4 y tema institucional azul oscuro (`#1E3A5F`) sobre fondo claro.
- `src/main.tsx`: polyfill de `Buffer` y montaje de React.
- `src/App.tsx`: IDL de Anchor 0.29.0, derivación de PDAs (`config` y `attendance`), manejo de `u64` con `BN`, proveedores de Solana/Phantom y las 4 pantallas de ChileDAO-Gob.
