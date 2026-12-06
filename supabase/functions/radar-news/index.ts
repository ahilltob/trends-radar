import { handleNewsCollection } from './handler.mjs';

Deno.serve(request => handleNewsCollection(request, Deno.env.toObject()));
