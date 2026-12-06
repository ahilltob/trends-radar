import { handleMatching } from './handler.mjs';

Deno.serve(request => handleMatching(request, Deno.env.toObject()));
