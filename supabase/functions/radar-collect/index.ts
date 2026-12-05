import { handleCollection } from './handler.mjs';

Deno.serve(request => handleCollection(request, Deno.env.toObject()));
