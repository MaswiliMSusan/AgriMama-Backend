
import { findSession } from "../services/auth/sessionService.js";


export async function authenticate(request, reply) {
  request.log.info("AUTH 1: Middleware started");

  const token = request.cookies?.agrimama_session;

  request.log.info({
    hasCookie: Boolean(token),
  }, "AUTH 2: Session cookie checked");

  if (!token) {
    return reply.code(401).send({
      success: false,
      message: "Authentication required.",
    });
  }

  request.log.info("AUTH 3: Looking up session");

  const session = await findSession(token);

  request.log.info({
    sessionFound: Boolean(session),
    userFound: Boolean(session?.user),
  }, "AUTH 4: Session lookup completed");

  if (!session || !session.user || !session.user.isActive) {
    return reply.code(401).send({
      success: false,
      message: "Your session is invalid or has expired. Please log in again.",
    });
  }

  request.authUser = session.user;
  request.authSession = session;

  request.log.info("AUTH 5: Authentication completed");
}
