/** One-click example inputs for the detect view. */
export interface Sample {
  id: string;
  label: string;
  hint: string;
  input: string;
}

const EXPRESS = `// Express checkout route (legacy monolith)
import express from 'express';
import axios from 'axios';

const app = express();
app.use(express.json());

app.post('/api/checkout', async (req, res) => {
  const { userId, sku, quantity, cardToken } = req.body;

  // 1. Profile for loyalty discount (nice to have)
  const user = await axios.get(\`http://users-svc/v1/users/\${userId}\`, { timeout: 800 });

  // 2. Reserve stock (reservation id makes it idempotent)
  const reservation = await axios.post('http://inventory-svc/v1/reservations', {
    sku, quantity, reservationId: \`res-\${userId}-\${sku}\`,
  }, { timeout: 800 });

  // 3. Charge the card — retried 3 times on any error!
  let charge;
  for (let i = 0; i < 3; i++) {
    try {
      charge = await axios.post('http://payments-svc/v1/charges', {
        userId, amount: reservation.data.price * quantity, cardToken,
      });
      break;
    } catch (e) { /* try again */ }
  }

  res.status(201).json({ orderId: charge?.data.id, tier: user.data.tier });
});`;

const OPENAPI = `openapi: 3.0.3
info: { title: Transfers API, version: 2.0.0 }
paths:
  /transfers:
    post:
      summary: Move money between two accounts
      description: |
        1. GET  accounts-svc /accounts/{from}        (check balance, 500ms timeout, 2 retries)
        2. POST fraud-svc    /checks                 (risk score; if fraud-svc is down we allow transfers under $500)
        3. POST ledger-svc   /holds                  (place hold on source funds, Idempotency-Key header)
        4. POST rails-svc    /payouts                (send money over the bank rails, 10s timeout, no idempotency key)
        5. POST notify-svc   /emails                 (receipt email)
      parameters:
        - in: header
          name: Idempotency-Key
          required: true
          schema: { type: string }
      responses:
        '201': { description: Transfer created }
        '402': { description: Insufficient funds }
        '422': { description: Blocked by fraud rules }
        '503': { description: A dependency is unavailable }`;

const PROSE = `Ride booking flow for our mobile app.

When a rider taps "Book", the app calls POST /v1/rides. The booking API:
- looks up the rider profile in the riders service (used for saved places and rating; not essential),
- asks the pricing service for a fare quote (must have a price to book),
- authorises the fare on the rider's card through Stripe (a pre-authorisation, not a capture),
- asks the dispatch service to find and assign the nearest driver — this can say "no drivers available",
- writes the ride to the Postgres rides table,
- publishes a "ride.booked" event to Kafka so analytics and push notifications can react.

Today nothing has explicit timeouts, and if dispatch fails the card authorisation is left hanging.`;

export const SAMPLES: readonly Sample[] = [
  { id: 'express', label: 'Express checkout', hint: 'Node route calling 3 services', input: EXPRESS },
  { id: 'openapi', label: 'OpenAPI /transfers', hint: 'OpenAPI 3 snippet', input: OPENAPI },
  { id: 'prose', label: 'Ride booking (plain English)', hint: 'A described flow', input: PROSE },
];
