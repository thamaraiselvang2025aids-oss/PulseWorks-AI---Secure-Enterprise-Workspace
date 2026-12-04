import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { loadRecentActivity, loadRecentChatMessages } from "../realtime.js";

const router = Router();
router.use(requireAuth);

router.get("/activity", async (req, res, next) => {
  try {
    res.json(await loadRecentActivity());
  } catch (error) {
    next(error);
  }
});

router.get("/chat/messages", async (req, res, next) => {
  try {
    res.json(await loadRecentChatMessages());
  } catch (error) {
    next(error);
  }
});

export default router;
