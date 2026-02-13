import express from "express";
import cors from "cors";

import { runFullAudit } from "./lighthouse.mjs";

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());

app.post("/api/evaluate", async (req, res) => {
  try {
    const { url } = req.body || {};

    if (!url || typeof url !== "string") {
      return res.status(400).json({ error: "URL is required." });
    }

    const normalizedUrl = url.startsWith("http://") || url.startsWith("https://")
      ? url
      : `https://${url}`;

    const output = await runFullAudit(normalizedUrl);

    // Derive DAME-style rollup scores from Lighthouse output
    const webAnalytics = output.webAnalytics || { score: 0 };
    const socialMedia = output.socialMedia || { score: 0 };
    const mobile = output.mobile || { score: 0 };
    const seo = output.seo || { score: 0 };
    const uiFriendliness = output.uiFriendliness || { compositeScore: 0 };

    const dimensions = [
      { id: "webAnalytics", label: "Web Analytics", score: webAnalytics.score || 0 },
      { id: "seo", label: "SEO", score: seo.score || 0 },
      { id: "social", label: "Social Media Analytics", score: socialMedia.score || 0 },
      { id: "mobile", label: "Mobile Responsiveness", score: mobile.score || 0 },
      { id: "ui", label: "UI & Others", score: uiFriendliness.compositeScore || 0 }
    ];

    const scoresForOverall = dimensions.map(d => d.score).filter(s => typeof s === "number");
    const overallScore = scoresForOverall.length
      ? Math.round(scoresForOverall.reduce((a, b) => a + b, 0) / scoresForOverall.length)
      : 0;

    let level = "Average";
    if (overallScore < 40) level = "Below Average";
    else if (overallScore > 70) level = "Above Average";

    const responsePayload = {
      success: true,
      url: output.url,
      timestamp: output.timestamp,
      overallScore,
      level,
      dimensions,
      webAnalytics: output.webAnalytics,
      socialMedia: output.socialMedia,
      mobile: output.mobile,
      seo: output.seo,
      uiFriendliness: output.uiFriendliness,
      recommendations: output.recommendations
    };

    return res.json(responsePayload);
  } catch (err) {
    console.error("❌ API /api/evaluate failed:", err?.message || err);
    return res.status(500).json({ error: "Failed to run Lighthouse audit." });
  }
});

app.get("/health", (req, res) => {
  res.json({ status: "ok", service: "DAME Lighthouse backend", time: new Date().toISOString() });
});

app.listen(PORT, () => {
  console.log(`DAME Lighthouse backend running on port ${PORT}`);
});
