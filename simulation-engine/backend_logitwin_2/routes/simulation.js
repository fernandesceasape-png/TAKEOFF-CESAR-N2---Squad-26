const express = require("express");
const router = express.Router();

const {
  getConfig,
  updateConfig,
  triggerStress,
  resetSimulation,
  getGatesSnapshot,
} = require("../services/simulationService");

router.get("/gates", (req, res) => {
  res.json(getGatesSnapshot());
});

router.get("/config", (req, res) => {
  res.json(getConfig());
});

router.put("/config", (req, res) => {
  res.json(updateConfig(req.body));
});

router.post("/stress", (req, res) => {
  res.json(triggerStress(req.body));
});

router.post("/reset", (req, res) => {
  res.json(resetSimulation());
});

module.exports = router;
