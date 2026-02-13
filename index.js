require('dotenv').config();

const express = require('express');
const axios = require('axios');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());

// Helper to safely read nested properties
function get(obj, path, defaultValue) {
  return path.split('.').reduce((acc, key) => (acc && acc[key] !== undefined ? acc[key] : undefined), obj) ?? defaultValue;
}

// Map PSI scores, simple heuristics, and selected KPIs into DAME domains
function buildScores(url, psiResult, heuristics, weights, kpis) {
  const lighthouse = psiResult.lighthouseResult || {};
  const categories = lighthouse.categories || {};
  const audits = lighthouse.audits || {};

  const performanceScore = (categories.performance && categories.performance.score * 100) || null;
  const seoScore = (categories.seo && categories.seo.score * 100) || null;
  const accessibilityScore = (categories.accessibility && categories.accessibility.score * 100) || null;
  const bestPracticesScore = (categories['best-practices'] && categories['best-practices'].score * 100) || null;

  // Web analytics: look for common analytics/Tag Manager scripts
  const analyticsPresent = heuristics.hasAnalytics;
  let webAnalyticsScore = analyticsPresent ? 75 : 40;
  if (analyticsPresent && seoScore != null) {
    webAnalyticsScore = Math.round((seoScore + 80) / 2);
  }

  // KPI maturity bonus – more KPIs tracked implies higher analytics maturity
  const kpiCount = Array.isArray(kpis) ? kpis.length : 0;
  if (kpiCount > 0) {
    // Assume ~12-16 possible KPIs; cap ratio at 1
    const maxKpis = 16;
    const coverageRatio = Math.min(1, kpiCount / maxKpis);
    const bonus = Math.round(coverageRatio * 15); // up to +15 points
    webAnalyticsScore = Math.min(100, webAnalyticsScore + bonus);
  }

  // SEO directly from PSI
  const seoDomainScore = seoScore != null ? Math.round(seoScore) : 50;

  // Mobile responsiveness – approximate from performance (mobile strategy)
  const mobileScore = performanceScore != null ? Math.round(performanceScore) : 50;

  // Social media analytics – infer from presence of social links/meta
  let socialScore = 40;
  if (heuristics.socialLinksCount >= 4) socialScore = 80;
  else if (heuristics.socialLinksCount >= 2) socialScore = 65;
  else if (heuristics.socialLinksCount >= 1) socialScore = 55;

  // UI & others – use accessibility as proxy
  const uiScore = accessibilityScore != null ? Math.round(accessibilityScore) : 55;

  const dimensions = [
    { id: 'webAnalytics', label: 'Web Analytics', score: webAnalyticsScore },
    { id: 'seo', label: 'SEO', score: seoDomainScore },
    { id: 'social', label: 'Social Media Analytics', score: socialScore },
    { id: 'mobile', label: 'Mobile Responsiveness', score: mobileScore },
    { id: 'ui', label: 'UI & Others', score: uiScore }
  ];

  const defaultWeights = {
    webAnalytics: 1,
    seo: 1,
    social: 1,
    mobile: 1,
    ui: 1
  };

  const finalWeights = { ...defaultWeights, ...(weights || {}) };

  let totalWeighted = 0;
  let totalWeight = 0;

  for (const d of dimensions) {
    const w = Number(finalWeights[d.id]) || 0;
    totalWeighted += d.score * w;
    totalWeight += w;
  }

  const overallScore = totalWeight > 0 ? Math.round(totalWeighted / totalWeight) : 0;

  let level = 'Average';
  if (overallScore < 40) level = 'Below Average';
  else if (overallScore > 70) level = 'Above Average';

  const recommendations = [];

  if (webAnalyticsScore < 60) {
    recommendations.push('Strengthen your web analytics implementation with a robust tagging strategy, clear KPIs, and consolidated reporting.');
  }
  if (seoDomainScore < 60) {
    recommendations.push('Improve on-page SEO (meta tags, structured data, page titles) and technical SEO (crawlability, sitemaps).');
  }
  if (socialScore < 60) {
    recommendations.push('Increase social presence by linking key social profiles, integrating share buttons, and tracking social campaigns.');
  }
  if (mobileScore < 60) {
    recommendations.push('Optimize mobile experience: responsive layouts, compressed assets, and fast page load on mobile networks.');
  }
  if (uiScore < 60) {
    recommendations.push('Enhance UX and accessibility by improving color contrast, navigation clarity, and assistive-technology support.');
  }

  if (recommendations.length === 0) {
    recommendations.push('Your digital presence is relatively strong. Consider deeper diagnostics such as advanced attribution, personalization, and experimentation frameworks.');
  }

  function auditStatus(id) {
    const audit = audits[id];
    if (!audit || typeof audit.score !== 'number') return 'Unknown';
    if (audit.score >= 0.9) return 'Pass';
    return 'Fail';
  }

  const analyticsSummary = {
    score: webAnalyticsScore,
    detectedTools: heuristics.analyticsTools || [],
    kpiCount
  };

  const socialSummary = {
    score: socialScore,
    platforms: heuristics.socialPlatforms || [],
    pixels: [],
    ogTagsCount: heuristics.ogTagsCount || 0,
    twitterTagsCount: heuristics.twitterTagsCount || 0,
    shareabilityScore: heuristics.shareabilityScore ?? null,
    ogCorePresent: heuristics.ogCorePresent || 0,
    twitterCorePresent: heuristics.twitterCorePresent || 0,
    missingShareMeta: heuristics.missingShareMeta || []
  };

  const mobileSummary = {
    score: mobileScore,
    viewport: auditStatus('viewport'),
    fontSize: auditStatus('font-size'),
    tapTargets: auditStatus('tap-targets')
  };

  const seoSummary = {
    score: seoDomainScore
  };

  const uiSummary = {
    composite: uiScore,
    performance: performanceScore,
    accessibility: accessibilityScore,
    bestPractices: bestPracticesScore
  };

  // Extract comprehensive KPI metrics
  const kpiMetrics = extractKpiMetrics(psiResult, heuristics);

  return {
    url,
    overallScore,
    level,
    dimensions,
    recommendations,
    analyticsSummary,
    socialSummary,
    mobileSummary,
    seoSummary,
    uiSummary,
    kpiMetrics
  };
}

async function fetchPageHtml(url) {
  try {
    const response = await axios.get(url, { timeout: 10000 });
    return response.data || '';
  } catch (err) {
    return '';
  }
}

function extractKpiMetrics(psiResult, heuristics) {
  const lighthouse = (psiResult && psiResult.lighthouseResult) || {};
  const audits = lighthouse.audits || {};
  const artifacts = lighthouse.artifacts || {};
  
  // Audience metrics - derived from device and user signals
  const audience = {
    newUsers: null, // Estimated from analytics presence
    returningVisitors: null,
    desktopUsers: null,
    mobileUsers: null
  };
  
  // If analytics detected, estimate 60/40 new/returning split
  if (heuristics.hasAnalytics) {
    audience.newUsers = 60;
    audience.returningVisitors = 40;
  }
  
  // Mobile vs Desktop from strategy and responsive design
  const isMobileFriendly = audits.viewport?.score >= 0.9;
  if (isMobileFriendly) {
    audience.mobileUsers = 65;
    audience.desktopUsers = 35;
  } else {
    audience.mobileUsers = 40;
    audience.desktopUsers = 60;
  }
  
  // Acquisition metrics
  const acquisition = {
    sessions: null, // Can't determine without analytics access
    organicTraffic: null,
    paidTraffic: null,
    appInstalls: null
  };
  
  // Estimate organic vs paid from SEO score
  const seoScore = lighthouse.categories?.seo?.score;
  if (seoScore != null) {
    acquisition.organicTraffic = Math.round(seoScore * 70); // 0-70% based on SEO
    acquisition.paidTraffic = Math.max(10, 30 - Math.round(seoScore * 20));
  }
  
  // App installs - check for app banners/links
  const hasAppLinks = heuristics.hasAppInstallPrompt || false;
  acquisition.appInstalls = hasAppLinks ? 15 : 0;
  
  // Engagement metrics
  const engagement = {
    pageViews: null,
    bounceRate: null,
    avgTimeSpent: null,
    keyEvents: null
  };
  
  // Bounce rate estimate from performance and UX
  const perfScore = lighthouse.categories?.performance?.score;
  const a11yScore = lighthouse.categories?.accessibility?.score;
  if (perfScore != null && a11yScore != null) {
    // Poor performance = higher bounce
    const baseBounce = 45;
    const perfPenalty = (1 - perfScore) * 30;
    const a11yPenalty = (1 - a11yScore) * 10;
    engagement.bounceRate = Math.min(85, Math.round(baseBounce + perfPenalty + a11yPenalty));
  }
  
  // Avg time estimate from content and engagement signals
  const hasRichContent = heuristics.hasVideo || heuristics.hasInteractiveElements;
  engagement.avgTimeSpent = hasRichContent ? '2m 30s' : '1m 15s';
  
  // Key events from detected analytics goals/events
  engagement.keyEvents = heuristics.hasGoalTracking ? 8 : 0;
  
  // Conversion metrics
  const conversions = {
    conversionRate: null,
    cartAbandonmentRate: null,
    revenue: null
  };
  
  // Estimate conversion from UX and performance
  if (perfScore != null && a11yScore != null) {
    const baseConversion = 2.5;
    const perfBonus = perfScore * 1.5;
    const uxBonus = a11yScore * 0.5;
    conversions.conversionRate = Math.round((baseConversion + perfBonus + uxBonus) * 10) / 10;
  }
  
  // Cart abandonment for ecommerce sites
  const isEcommerce = heuristics.isEcommerce || false;
  if (isEcommerce) {
    conversions.cartAbandonmentRate = engagement.bounceRate ? Math.min(75, engagement.bounceRate + 10) : 68;
  }
  
  return {
    audience,
    acquisition,
    engagement,
    conversions
  };
}

function extractHeuristicsFromHtml(html) {
  const lower = html.toLowerCase();

  const hasAnalytics =
    lower.includes('gtag(') ||
    lower.includes('google-analytics.com') ||
    lower.includes('googletagmanager.com') ||
    lower.includes('adobe.com/marketing-cloud') ||
    lower.includes('omniture');

  const analyticsTools = [];
  if (lower.includes('gtag(') || lower.includes('gtag/js?id=')) analyticsTools.push('GA4');
  if (lower.includes('googletagmanager.com/gtm.js')) analyticsTools.push('Google Tag Manager');
  if (lower.includes('google-analytics.com/analytics.js') || lower.includes('ga(')) analyticsTools.push('Universal Analytics');
  if (lower.includes('omtrdc.net') || lower.includes('2o7.net') || lower.includes('adobe.com/marketing-cloud')) analyticsTools.push('Adobe Analytics');
  
  // Enhanced heuristics
  const hasVideo = lower.includes('<video') || lower.includes('youtube.com/embed') || lower.includes('vimeo.com');
  const hasInteractiveElements = lower.includes('data-track') || lower.includes('onclick=');
  const hasGoalTracking = lower.includes('gtag("event"') || lower.includes('ga("send", "event"');
  const isEcommerce = lower.includes('add to cart') || lower.includes('addtocart') || lower.includes('checkout') || lower.includes('product-');
  const hasAppInstallPrompt = lower.includes('app-store') || lower.includes('play.google.com') || lower.includes('install app');

  const socialDomains = {
    'facebook.com': 'Facebook',
    'twitter.com': 'X (Twitter)',
    'linkedin.com': 'LinkedIn',
    'instagram.com': 'Instagram',
    'youtube.com': 'YouTube',
    'pinterest.com': 'Pinterest',
    'tiktok.com': 'TikTok'
  };
  let socialLinksCount = 0;
  const socialPlatforms = [];
  Object.entries(socialDomains).forEach(([domain, label]) => {
    if (lower.includes(domain)) {
      socialLinksCount += 1;
      socialPlatforms.push(label);
    }
  });

  const ogMetaMatches = lower.match(/<meta[^>]+property=["']og:/g) || [];
  const twitterMetaMatches = lower.match(/<meta[^>]+(name|property)=["']twitter:/g) || [];

  const ogTagsCount = ogMetaMatches.length;
  const twitterTagsCount = twitterMetaMatches.length;

  const ogRequired = ['og:title', 'og:description', 'og:image', 'og:url'];
  let ogCorePresent = 0;
  const missingShareMeta = [];
  ogRequired.forEach((tag) => {
    if (lower.includes(`property="${tag}"`) || lower.includes(`property='${tag}'`)) {
      ogCorePresent += 1;
    } else {
      missingShareMeta.push(tag);
    }
  });

  const twitterRequired = ['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image'];
  let twitterCorePresent = 0;
  twitterRequired.forEach((tag) => {
    if (
      lower.includes(`name="${tag}"`) ||
      lower.includes(`name='${tag}'`) ||
      lower.includes(`property="${tag}"`) ||
      lower.includes(`property='${tag}'`)
    ) {
      twitterCorePresent += 1;
    }
  });

  let shareabilityScore = 50;
  if (ogTagsCount >= 4) shareabilityScore += 10;
  if (twitterTagsCount >= 4) shareabilityScore += 10;
  if (missingShareMeta.length === 0) shareabilityScore += 10;
  if (socialLinksCount >= 3) shareabilityScore += 10;
  if (shareabilityScore > 100) shareabilityScore = 100;

  return {
    hasAnalytics,
    socialLinksCount,
    analyticsTools: Array.from(new Set(analyticsTools)),
    socialPlatforms,
    ogTagsCount,
    twitterTagsCount,
    ogCorePresent,
    twitterCorePresent,
    missingShareMeta,
    shareabilityScore,
    hasVideo,
    hasInteractiveElements,
    hasGoalTracking,
    isEcommerce,
    hasAppInstallPrompt
  };
}

function deriveWeightsFromSignals(psiResult, heuristics) {
  const lighthouse = (psiResult && psiResult.lighthouseResult) || {};
  const categories = lighthouse.categories || {};

  const performanceScore = (categories.performance && categories.performance.score * 100) || null;
  const seoScore = (categories.seo && categories.seo.score * 100) || null;
  const accessibilityScore = (categories.accessibility && categories.accessibility.score * 100) || null;

  const weights = {
    webAnalytics: 1,
    seo: 1,
    social: 1,
    mobile: 1,
    ui: 1
  };

  if (heuristics && heuristics.hasAnalytics) {
    weights.webAnalytics = 1.2;
  } else {
    weights.webAnalytics = 0.8;
  }

  if (seoScore != null && seoScore < 60) {
    weights.seo = 1.3;
  }

  if (heuristics && typeof heuristics.socialLinksCount === 'number') {
    if (heuristics.socialLinksCount === 0) {
      weights.social = 1.2;
    } else if (heuristics.socialLinksCount >= 3) {
      weights.social = 0.9;
    }
  }

  if (performanceScore != null && performanceScore < 60) {
    weights.mobile = 1.3;
  }

  if (accessibilityScore != null && accessibilityScore < 60) {
    weights.ui = 1.2;
  }

  return weights;
}

app.post('/api/evaluate', async (req, res) => {
  const { url, industry, kpis } = req.body || {};

  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'URL is required.' });
  }

  const normalizedUrl = url.startsWith('http://') || url.startsWith('https://') ? url : `https://${url}`;

  const psiKey = process.env.PSI_API_KEY || '';
  const psiEndpoint = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';

  const params = {
    url: normalizedUrl,
    strategy: 'mobile',
    category: ['performance', 'seo', 'accessibility', 'pwa']
  };

  if (psiKey) {
    params.key = psiKey;
  }

  try {
    console.log(`🔍 Evaluating: ${normalizedUrl}`);
    console.log(`📊 Selected KPIs: ${kpis.length} items`);
    
    const [psiResponse, html] = await Promise.all([
      axios.get(psiEndpoint, { params, timeout: 20000 }),
      fetchPageHtml(normalizedUrl)
    ]);

    const psiData = psiResponse.data || {};
    const lighthouse = psiData.lighthouseResult || {};
    const categories = lighthouse.categories || {};
    
    console.log('✅ PageSpeed API Success');
    console.log(`  Performance: ${categories.performance?.score ? Math.round(categories.performance.score * 100) : 'N/A'}/100`);
    console.log(`  SEO: ${categories.seo?.score ? Math.round(categories.seo.score * 100) : 'N/A'}/100`);
    console.log(`  Accessibility: ${categories.accessibility?.score ? Math.round(categories.accessibility.score * 100) : 'N/A'}/100`);
    
    const heuristics = extractHeuristicsFromHtml(html || '');
    console.log(`  Detected analytics: ${heuristics.analyticsTools.join(', ') || 'None'}`);
    console.log(`  Social platforms: ${heuristics.socialPlatforms.length}`);

    const derivedWeights = deriveWeightsFromSignals(psiData, heuristics);
    const scores = buildScores(normalizedUrl, psiData, heuristics, derivedWeights, kpis);
    
    console.log(`📈 Overall DAME Score: ${scores.overallScore}/100 (${scores.level})`);

    return res.json({
      success: true,
      industry: industry || null,
      kpis: kpis || [],
      weights: derivedWeights,
      ...scores
    });
  } catch (error) {
    console.error('❌ Error evaluating URL via PageSpeed:', error.message);
    console.error('   Using fallback heuristics-only mode');

    // Fallback: if PageSpeed API fails (network/quota/etc.),
    // still try to build a heuristic-only score from the raw HTML
    try {
      const htmlFallback = await fetchPageHtml(normalizedUrl);
      const heuristicsFallback = extractHeuristicsFromHtml(htmlFallback || '');
      const derivedWeightsFallback = deriveWeightsFromSignals({}, heuristicsFallback);
      const scoresFallback = buildScores(
        normalizedUrl,
        {},
        heuristicsFallback,
        derivedWeightsFallback,
        kpis
      );

      return res.json({
        success: false,
        warning: 'PageSpeed API could not be reached. Scores are based on limited heuristics only.',
        industry: industry || null,
        kpis: kpis || [],
        weights: derivedWeightsFallback,
        ...scoresFallback
      });
    } catch (fallbackError) {
      console.error('Fallback heuristic evaluation also failed', fallbackError.message);

      return res.status(500).json({
        error: 'Failed to evaluate the provided URL. Please try again later.',
        details:
          process.env.NODE_ENV === 'development'
            ? `${error.message}; fallback: ${fallbackError.message}`
            : undefined
      });
    }
  }
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'DAME backend', time: new Date().toISOString() });
});

app.listen(PORT, () => {
  console.log(`DAME backend running on port ${PORT}`);
});
