'use strict';

const parseNsd = require('./nsdParser');

const MAX_FILE_BYTES = 50 * 1024 * 1024;

function createAnalyzeNsdHandler() {
  return function analyzeNsd(req, res) {
    let text;
    if (Buffer.isBuffer(req.file?.buffer)) {
      if (req.file.buffer.length > MAX_FILE_BYTES) {
        return res.status(413).json({ error: 'NSD file exceeds the 50 MB upload limit.' });
      }
      text = req.file.buffer.toString('utf8');
    } else if (typeof req.body === 'string') {
      text = req.body;
    } else if (typeof req.body?.text === 'string') {
      text = req.body.text;
    } else {
      return res.status(400).json({
        error: 'Provide NSD text as a JSON "text" property, a text body, or a multipart "file" upload.'
      });
    }

    try {
      return res.json(parseNsd(text));
    } catch (error) {
      if (error instanceof RangeError) {
        const status = /upload limit|character limit/i.test(error.message) ? 413 : 400;
        return res.status(status).json({ error: error.message });
      }
      console.error('NSD analysis failed:', error);
      return res.status(500).json({ error: 'NSD analysis failed due to an internal server error.' });
    }
  };
}

function registerAnalyzeNsdRoute(app, uploadMiddleware) {
  if (!app || typeof app.post !== 'function') {
    throw new TypeError('An Express-compatible app with a post() method is required');
  }
  if (typeof uploadMiddleware !== 'function') {
    throw new TypeError('Provide upload middleware, for example multer().single("file")');
  }

  app.post('/api/analyze-nsd', uploadMiddleware, createAnalyzeNsdHandler());
}

module.exports = { createAnalyzeNsdHandler, registerAnalyzeNsdRoute, MAX_FILE_BYTES };
