const express = require("express");
const router = express.Router();

const { getConfig, updateConfig } = require("../services/simulationService");

router.get("/config", (req, res) => {
  res.json(getConfig());
});

router.put("/config", (req, res) => {
  res.json(updateConfig(req.body));
});

module.exports = router;
