import { sendMatchModel } from '../server/match-model.mjs';

export default function matchModel(request, response) {
  return sendMatchModel(request, response);
}
