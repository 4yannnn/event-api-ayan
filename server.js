// server.js
const express = require('express');
const cors = require('cors');
const fs = require('fs').promises;
const path = require('path');

const app = express();
app.use(cors()); // dev: allow all origins. For production set origin option.
app.use(express.json());

const DATA_DIR = path.join(__dirname, 'data');
const EVENTS_FILE = path.join(DATA_DIR, 'events.json');

// Simple write-queue to avoid concurrent writes clobbering file.
let writeLock = Promise.resolve();

function queueWrite(fn) {
  writeLock = writeLock.then(() => fn()).catch(() => fn());
  return writeLock;
}

async function ensureEventsFile() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(EVENTS_FILE);
  } catch {
    await fs.writeFile(EVENTS_FILE, '[]', 'utf8');
  }
}

async function readEvents() {
  try {
    const content = await fs.readFile(EVENTS_FILE, 'utf8');
    try {
      return JSON.parse(content);
    } catch (parseErr) {
      // Backup corrupted file and create a fresh one
      const backup = EVENTS_FILE + `.corrupt.${Date.now()}`;
      await fs.rename(EVENTS_FILE, backup);
      await fs.writeFile(EVENTS_FILE, '[]', 'utf8');
      console.error('events.json corrupted — backed up to', backup);
      return [];
    }
  } catch (err) {
    if (err.code === 'ENOENT') {
      await ensureEventsFile();
      return [];
    }
    throw err;
  }
}

async function writeEvents(events) {
  const tmp = EVENTS_FILE + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(events, null, 2), 'utf8');
  await fs.rename(tmp, EVENTS_FILE); // atomic-ish replace
}

// GET /api/events
app.get('/api/events', async (req, res) => {
  try {
    await ensureEventsFile();
    const events = await readEvents();
    res.json(events);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load events' });
  }
});

// POST /api/events
app.post('/api/events', async (req, res) => {
  try {
    const { title, description = '', date, location, maxAttendees } = req.body;

    // Required fields
    if (!title || !date || !location || maxAttendees === undefined) {
      return res.status(400).json({ error: 'Missing required fields. Required: title, date, location, maxAttendees' });
    }

    // Validate maxAttendees
    const maxA = Number(maxAttendees);
    if (!Number.isInteger(maxA) || maxA <= 0) {
      return res.status(400).json({ error: 'maxAttendees must be a positive integer' });
    }

    // Validate date (accept ISO / yyyy-mm-dd / datetime)
    const ts = Date.parse(date);
    if (isNaN(ts)) {
      return res.status(400).json({ error: 'Invalid date. Use ISO format (e.g. 2025-09-17 or 2025-09-17T14:00:00Z)' });
    }

    const eventId = 'EVT-' + Date.now();
    const newEvent = {
      eventId,
      title,
      description,
      date: new Date(ts).toISOString(),
      location,
      maxAttendees: maxA,
      currentAttendees: 0,
      status: 'upcoming',
      createdAt: new Date().toISOString()
    };

    // queue the write to avoid race conditions
    await ensureEventsFile();
    await queueWrite(async () => {
      const events = await readEvents();
      events.push(newEvent);
      await writeEvents(events);
    });

    // Return created resource
    res.status(201).json(newEvent);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error while creating event' });
  }
});

// Optional: serve a static frontend from /public
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Events API listening on port ${PORT}`));

