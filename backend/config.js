// Central settings used by the server, the database and the scripts.
const path = require('path');

// Everything that must survive restarts (database + uploaded photos + backups)
// lives in ONE folder. On a host, mount your persistent disk/volume here.
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, 'data');

module.exports = {
  DATA_DIR,
  UPLOAD_DIR: path.join(DATA_DIR, 'uploads'),
  BACKUP_DIR: path.join(DATA_DIR, 'backups'),

  // Money rules (ETB)
  CUSTOMER_FEE_RATE: 0.05,   // 5% added to the rent total on every booking
  OWNER_LISTING_FEE: 100,    // one-time fee to publish a listing

  // Booking rules
  MAX_BOOKING_DAYS: 90,      // one booking = at most 3 months (30 days = 1 month)
  EXTEND_WINDOW_DAYS: 7,     // a stay can be extended during the last 7 days before it ends
  EXTEND_GAP_DAYS: 7,        // a new booking starting within 7 days after the old one counts as a continuation

  // Where customers/owners send the service fee. Set these in your host's
  // environment variables (never hard-code account numbers in the code).
  payeeMethods() {
    const m = [];
    if (process.env.PAY_CBE_ACCOUNT) {
      m.push({
        id: 'cbe',
        label: 'CBE (Commercial Bank of Ethiopia)',
        account_number: process.env.PAY_CBE_ACCOUNT,
        account_name: process.env.PAY_CBE_NAME || ''
      });
    }
    if (process.env.PAY_TELEBIRR_NUMBER) {
      m.push({
        id: 'telebirr',
        label: 'Telebirr',
        account_number: process.env.PAY_TELEBIRR_NUMBER,
        account_name: process.env.PAY_TELEBIRR_NAME || ''
      });
    }
    return m;
  }
};
