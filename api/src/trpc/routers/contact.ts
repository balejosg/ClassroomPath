import { z } from 'zod';

import { getClientIp } from '../../lib/http-request-meta.js';
import { submitContactRequest } from '../../services/contact-request.service.js';
import { publicProcedure, router } from '../trpc.js';

const ContactRequestInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  center: z.string().trim().min(1).max(200),
  email: z.string().trim().max(254).email(),
  classrooms: z.number().int().min(1).max(10_000).optional(),
  technicalOwner: z.string().trim().max(120).optional(),
  deploymentPartnerNeed: z.enum(['no', 'yes', 'notSure']).optional(),
  intent: z.enum(['quote', 'remoteActivation', 'demo']),
});

export const contactRouter = router({
  submit: publicProcedure.input(ContactRequestInputSchema).mutation(async ({ ctx, input }) => {
    await submitContactRequest(input, getClientIp(ctx.req));
    return { success: true };
  }),
});
