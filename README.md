# Stranger Chat

A simple real-time stranger chat web app built with Node.js, Express, and Socket.IO.

## Features

- Country selection with 18+ age/rules confirmation
- Country-aware waiting queue (prefers matching users from different countries)
- Real-time messaging with stranger's country shown at the top
- **Next**, **Report** (logged to `reports.json`), and **Block** controls
- Profanity filter (`***`), 500-character message limit, rate limiting (5 messages / 5s), and XSS-safe text rendering

## Run Locally

```bash
npm install
npm start
```

Open `http://localhost:3000` in two browser tabs to test.

## Deployment

The server listens on `process.env.PORT || 3000` and starts with `npm start` (`node server.js`).
