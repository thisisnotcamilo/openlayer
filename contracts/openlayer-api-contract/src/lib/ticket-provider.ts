import z from 'zod/v4'

export const TicketProviderSchema = z.enum(['linear', 'github'])
