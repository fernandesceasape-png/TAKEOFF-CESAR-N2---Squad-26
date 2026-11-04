const express = require("express");
const router = express.Router();

const { getContainerSuggestions } = require("../services/containerSuggestionService");
const { getRecommendationSuspension } = require("../services/riskMonitorService");

router.get("/suggestions", (req, res) => {
  res.json(getContainerSuggestions(undefined, { suspension: getRecommendationSuspension() }));
});

module.exports = router;
