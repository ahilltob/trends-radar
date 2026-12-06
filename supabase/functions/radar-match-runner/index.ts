import { handleRunner } from './handler.mjs';

Deno.serve(request => handleRunner(request,Deno.env.toObject()));
