# Photon Arena — 60 FPS Quantum Semiconductor Multiplayer Battleground

An interactive, museum-grade **60 FPS real-time multiplayer web game** set inside a subatomic **Quantum Octagon**. Up to **8 players** (plus intelligent AI Bots) join via **QR Code / 4-Letter Room Code** on their mobile phones (4G/5G or Wi-Fi) while the laptop/projector displays the **Host Spectator Arena**.

Players harvest real band-gap **Photons** (`1.8 eV` AlGaAs Red up to `3.4 eV` GaN Near-UV), contest **Excitation Region** photon surges, collect **5 Quantum Power-Ups**, weaponize their carried energy into spectrally-shifting **Sinusoidal Photon Beams**, and bank `eV` into their **Semiconductor Home Base** before the match timer expires.

---

## Quick Start (Local)

```bash
cd photon-arena
npm install
npm start
```

*(If Node.js is not installed on your local machine, you can also start the zero-dependency 60Hz local server with `python3 local_server.py` inside `photon-arena/`.)*

Then open:
- **Landing Page:** `http://localhost:3000`
- **Host Lobby & Big-Screen Spectator:** `http://localhost:3000/host`
- **Mobile Player Controller:** Scan the on-screen **QR Code** or open `http://localhost:3000/play?room=XXXX`

---

## Deploying Publicly to Render / Railway / Fly.io (4G/5G Mobile Play)

Because `photon-arena` runs over standard **HTTPS + WSS (WebSockets)** and dynamically generates its QR join URL from `window.location.origin + '/?room=' + roomCode`, players on **4G/5G cellular networks** or different Wi-Fi networks can join immediately once deployed:

### Deploy on Render (Free Tier)
1. Push this repository to GitHub.
2. In the [Render Dashboard](https://dashboard.render.com/), create a new **Web Service** connected to your repository.
3. If deploying from the parent repository, set **Root Directory** to `photon-arena` (or use the included `photon-arena/render.yaml` Blueprint).
4. Set:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
5. Once live at `https://your-app.onrender.com`, open `/host` on the projector/laptop and have players scan the QR code with their phone cameras.

### Deploy with Docker (Fly.io / Railway / Cloud Run)
```bash
cd photon-arena
docker build -t photon-arena .
docker run -p 3000:3000 photon-arena
```
