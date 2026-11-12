# Aether Realty AI

> **Autonomous Omnichannel AI SDR & Voice Receptionist for Real Estate Brokerages**  
> Conversational AI built for modern real estate: Web Chat, Meta WhatsApp, and Low-Latency Voice Calling powered by Google Gemini, PostgreSQL, Twilio, and Deepgram.

[![Node.js Version](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/tests-18%20passing-success.svg)]()
[![Compliance](https://img.shields.io/badge/compliance-NAR%20%7C%20Fair%20Housing%20%7C%20TCPA-blueviolet.svg)]()

---

## 🌟 Overview

**Aether Realty AI** is a multi-tenant, production-grade real estate automation platform designed to turn inbound inquiries into booked client appointments. It acts as an autonomous **Sales Development Representative (SDR)** that greets prospective buyers, sellers, renters, and investors 24/7 across multiple communication channels, qualifies their purchasing power and readiness, matches them with verified database listings, and books showings directly onto the brokerage's calendar.

### Key Highlights
- **Omnichannel Engagement**: Website Chat widget (`/widget`), WhatsApp Cloud API (Meta Graph API), and low-latency Phone Calls (Twilio Voice WebSocket streaming).
- **Consultative Sales SDR Engine**: Listens &rarr; answers from verified inventory &rarr; closes with an appointment offer: *"Should I book an appointment for you, sir/ma'am, and our team will reach out to you with all the details?"*.
- **Zero-Hallucination Inventory**: Property recommendations strictly match active database listings. If no properties match, the AI bridges with an off-market consultation.
- **Fair Housing & NAR Settlement Compliant**: Strict non-discrimination guards and electronic buyer representation agreement disclosures prior to touring.
- **Appointment-Gated Lead Temperature**: Leads remain `MEDIUM` or `COLD` while casually browsing; only explicit appointment requests (or verified high-net-worth clients $\ge \$800\text{k}$) elevate leads to `HOT` status for immediate human agent handoff.
- **Dynamic Brokerage Directives**: Dedicated **Company Info** dashboard for agency owners to customize brokerage profile, commission terms, and dynamic AI guidelines.
- **100% Free-Tier Architecture Friendly**: Designed to run seamlessly with zero required credit cards or upfront paywalls (Meta WhatsApp Cloud API 1,000 free conversations/mo, Neon serverless PostgreSQL, Google Gemini 1.5 Flash).

---

## 📐 Architecture

```mermaid
flowchart TD
    subgraph InboundChannels["Inbound Channels"]
        Web["🌐 Website Chat Widget\n(/widget, /api/receptionist/chat)"]
        WA["💬 WhatsApp\n(Meta Cloud API Webhook)"]
        Voice["📞 Voice Phone Calls\n(Twilio Media Streams WebSocket)"]
    end

    subgraph CoreEngine["Aether AI Conversation & SDR Engine"]
        Router["Channel Ingestion & Normalizer"]
        Gemini["Google Gemini 1.5/2.0 Flash\n(Structured Extraction & Response)"]
        VoicePipeline["Deepgram STT (Flux) + ElevenLabs / Gemini TTS\n(Live Interruption & Barge-in)"]
        InventoryMatcher["Strict Inventory DB Matcher\n(PostgreSQL / Parameterized Filters)"]
        Scorer["Lead Scoring & Qualification Engine\n(Appointment-Gated HOT Promotion)"]
    end

    subgraph DataAndIntegrations["Database & Integrations"]
        DB[("PostgreSQL\n(Neon Cloud / Local)")]
        Vault["Encrypted Credential Vault\n(AES-256-GCM)"]
        GCal["Google Calendar API\n(Automated Showing Scheduling)"]
        FollowUp["In-Process Follow-up Worker\n(WhatsApp & SMS Drip Sequences)"]
    end

    subgraph HumanHandoff["Human Agent Handoff"]
        HotLead["🔥 HOT Lead Alert & Human Takeover"]
        Dashboard["🖥️ React Agency Dashboard\n(Leads, Calls, Company Info, Analytics)"]
    end

    Web --> Router
    WA --> Router
    Voice --> VoicePipeline --> Router

    Router --> Gemini
    Gemini --> InventoryMatcher --> DB
    Gemini --> Scorer --> DB
    Scorer -->|Appointment Booked / High-Net-Worth| HotLead --> Dashboard
    Scorer --> FollowUp --> WA
    Scorer --> GCal
    Vault --> Gemini
```

---

## 🚀 Features

### 1. Consultative Sales SDR & Appointment Booking
- **Natural Requirement Discovery**: Captures location, property type, bedroom/bathroom counts, budget range, and timeline without sounding robotic.
- **Calibrated Anti-Rambling & Token Defense**: Deflects off-topic distractions (jokes, code, crypto, politics) while remaining patient and empathetic with personal relocation and family context.
- **Standardized Appointment Handoff**: Once the buyer expresses interest or requests a showing, the AI books the requested slot and notifies human customer care agents immediately.

### 2. Live Bidirectional Voice Receptionist
- **Real-Time Streaming**: Low-latency WebSocket streaming (`/voice/stream`) using Twilio Media Streams, Deepgram STT (Flux), and Gemini / ElevenLabs.
- **Caller Interruption Detection**: Detects when a caller speaks over the AI, cancels ongoing audio synthesis, clears Twilio audio buffers, and responds naturally.
- **TCPA & Quiet Hours Compliance**: Automatic outbound calling restrictions honoring local time zones (8:00 AM – 9:00 PM) with consent enforcement.

### 3. Dual-Engine Messaging Architecture
- **Meta WhatsApp Cloud API (Primary)**: Uses Meta's official Graph API for direct bidirectional messaging without third-party aggregator markups or 10DLC fees.
- **Twilio SMS (Dormant Ready-Mode)**: Full US domestic SMS fallback engine baked in, activated with a single click in the dashboard when needed.

### 4. Agency Owner Dashboard
- **Leads & Pipeline**: Real-time Kanban / list view with lead temperature filters (`HOT`, `MEDIUM`, `COLD`), qualification confidence, and full transcripts.
- **Company Info Portal**: Update brokerage name, phone, license numbers, about us text, and custom operational instructions that dynamically inject into the AI's prompt.
- **Call Simulator & Audio Player**: Test voice flows directly inside the browser using microphone input or simulated caller scripts.
- **Integrations Vault**: Securely save API keys for Gemini, Twilio, Meta, Deepgram, and ElevenLabs with real-time authentication probing.

---

## 🛠️ Tech Stack

| Component | Technology |
| :--- | :--- |
| **Backend API** | Node.js (v18+), Express, WebSocket (`ws`), Helmet, CORS, Rate Limiting |
| **Frontend Dashboard** | React 18, Vite, TypeScript, Tailwind CSS, Lucide Icons |
| **Database** | PostgreSQL (Neon Cloud / Local), Connection Pooling, Migrations 001–015 |
| **LLM Reasoning** | Google Gemini 1.5 Flash / 2.0 Flash (`@google/genai`) |
| **Speech-to-Text (STT)** | Deepgram WebSocket API (`flux-general-en`) |
| **Text-to-Speech (TTS)** | ElevenLabs Flash v2.5 / Gemini TTS |
| **Telephony** | Twilio Voice (TwiML & Bi-directional Media Streams) |
| **Messaging** | Meta WhatsApp Cloud API (Graph API v21.0) & Twilio SMS |
| **Calendar Sync** | Google Calendar v3 API |

---

## 📂 Project Structure

```text
aether_realty/
├── backend/
│   ├── migrations/          # 15 ordered PostgreSQL migration scripts
│   ├── public/              # Embeddable website chat widget assets
│   ├── src/
│   │   ├── db.js            # PostgreSQL connection pool & tenant context
│   │   ├── env.js           # Environment validation & safety defaults
│   │   ├── index.js         # HTTP & WebSocket server entrypoint
│   │   ├── routes/
│   │   │   ├── dashboard.js # Authenticated agency dashboard & CRM API
│   │   │   └── webhooks.js  # Twilio, Meta WhatsApp, & public ingest webhooks
│   │   ├── services/
│   │   │   ├── calendar.js  # Google Calendar availability & appointment booking
│   │   │   ├── conversation.js # Core AI receptionist turn runner
│   │   │   ├── customerFacts.js# Deterministic & LLM fact extraction
│   │   │   ├── followupWorker.js# Background automated messaging drip worker
│   │   │   ├── gemini.js    # Gemini API wrapper with structured JSON output
│   │   │   ├── health.js    # Live provider connectivity and authentication checks
│   │   │   ├── identity.js  # Customer & lead identity resolution
│   │   │   ├── inventory.js # Parameterized property matching against active DB
│   │   │   ├── qualification.js # Full qualification and lead temperature scoring
│   │   │   └── voice/       # Real-time WebSocket audio streaming & interruption logic
│   │   └── tests/           # 18 comprehensive automated unit test suites
│   └── package.json
├── frontend/
│   ├── src/
│   │   ├── pages/           # Leads, Calls, Analytics, CompanyInfo, Integrations
│   │   ├── components/      # UI components, tables, modals, audio player
│   │   └── App.tsx          # Main React router and layout
│   ├── package.json
│   └── vite.config.ts
├── deploy/                  # Production Nginx configs, VPS setup, & backup scripts
├── scripts/                 # Standalone lead scoring and validation utilities
├── workflows/               # Optional n8n workflows (01-16) for external automation
├── docker-compose.yml       # Local development stack
├── docker-compose.prod.yml  # Production VPS deployment stack
├── .env.example             # Complete environment configuration template
└── README.md
```

---

## 🚦 Quick Start Guide

### Prerequisites
- **Node.js** v18.0.0 or higher
- **PostgreSQL** database (Local instance or free [Neon](https://neon.tech) cloud account)
- **Google Gemini API Key** (Free from [Google AI Studio](https://aistudio.google.com/))

### 1. Clone the Repository
```bash
git clone https://github.com/your-username/aether-realty-ai.git
cd aether-realty-ai
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` in both root and `backend/`:
```bash
cp .env.example .env
cp .env.example backend/.env
```

Open `.env` and fill in your database and API credentials:
```ini
# Runtime
NODE_ENV=development
PORT=3001
CORS_ORIGIN=http://localhost:5173,http://127.0.0.1:5173

# PostgreSQL Database (Neon or Local)
DATABASE_HOST=ep-example-123456.us-east-2.aws.neon.tech
DATABASE_PORT=5432
DATABASE_NAME=neondb
DATABASE_USER=neondb_owner
DATABASE_PASSWORD=your_neon_password
DATABASE_SSL=true

# Security & App Encryption
APP_ENCRYPTION_KEY=your-32-byte-hex-encryption-key-here
BOOTSTRAP_ADMIN_EMAIL=owner@demo.local
BOOTSTRAP_ADMIN_PASSWORD=ChangeMeNow!23
BOOTSTRAP_API_KEY=rea_demo_local_ingest_key

# Google Gemini API
GEMINI_API_KEY=AIzaSyYourGeminiApiKeyHere
```

### 3. Run Database Migrations & Seeds
```bash
cd backend
npm install
node src/scripts/migrate.js
node src/scripts/seed.js
```

### 4. Start the Development Servers
In one terminal, start the Backend API:
```bash
cd backend
npm run dev
# API running on http://localhost:3001
```

In a second terminal, start the Frontend Dashboard:
```bash
cd frontend
npm install
npm run dev
# Dashboard running on http://localhost:5173
```

Log in to the dashboard at `http://localhost:5173`:
- **Email**: `owner@demo.local`
- **Password**: `ChangeMeNow!23`

---

## 🧪 Testing

The platform includes 18 automated test suites covering lead scoring, deterministic fact extraction, customer deduplication, voice streams, TCPA quiet hours, and provider health.

Run all tests from the `backend/` directory:
```bash
cd backend
npm test
```

### End-to-End Chat Flow Test
Run the multi-turn receptionist integration test to verify the full customer journey:
```bash
node scripts/test_flow.js
```
Expected output:
- **Turn 1 (Browsing)**: Evaluates buyer budget/location &rarr; returns active listings &rarr; asks consultative closing question &rarr; scores as `MEDIUM`.
- **Turn 2 (Appointment)**: Detects appointment request &rarr; extracts contact details &rarr; elevates lead to `HOT` &rarr; confirms appointment.

---

## 🌐 Production Deployment (Ubuntu 24.04 VPS)

For a live production installation, use Docker Compose with Nginx reverse proxy and SSL/TLS.

```bash
# 1. Prepare VPS environment
sudo bash deploy/vps-setup.sh

# 2. Deploy repository
sudo mkdir -p /opt/aether-realty
sudo rsync -a --exclude node_modules --exclude .git ./ /opt/aether-realty/
cd /opt/aether-realty

# 3. Configure production environment
cp .env.example .env
nano .env
# Set NODE_ENV=production, DEMO_MODE=false, REQUIRE_WEBHOOK_SIGNATURES=true

# 4. Launch containers
docker compose -f docker-compose.prod.yml up -d --build
```

---

## ⚖️ Compliance & Disclosures

- **Fair Housing Act**: The AI assistant contains hardcoded guardrails preventing any discussion, inference, or filtering based on race, color, religion, sex, disability, familial status, or national origin.
- **NAR Settlement Disclosures**: For buyer tours, the AI automatically communicates the requirement for a written buyer representation agreement prior to any physical or virtual home showing.
- **TCPA Compliance**: Outbound voice calls and SMS follow-ups are restricted strictly to consent-based inquiries and enforce 8:00 AM – 9:00 PM local quiet hours based on lead phone area codes.

---

## 📄 License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.
