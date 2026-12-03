import { createSecureRouter, Permission } from "../middleware/permissions.middleware";
import {
  getConversation,
  sendMessage,
  joinCall,
} from "../controllers/message.controller";

const router = createSecureRouter();

router.get("/:conversationId", Permission.auth(), getConversation);
router.post("/:conversationId", Permission.auth(), sendMessage);
router.post("/:conversationId/call", Permission.auth(), joinCall);

export default router;
