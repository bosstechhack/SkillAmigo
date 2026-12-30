/* eslint-disable camelcase */

exports.shorthands = undefined;

// Completing or cancelling a paid booking credits the 2% fee to this account and
// writes a ledger row that references it, so the row has to exist.
// The id must match PLATFORM_ACCOUNT_ID in app/lib/platform.js, and the email is
// the one /api/overview_das reads revenue from. It gets no admin rights here.
exports.up = (pgm) => {
  pgm.sql(`
    INSERT INTO users (user_id, name, email)
    VALUES (
      '42f1519e-c88f-4ed7-8675-51b6f5d94d5b',
      'SkillAmigo Platform',
      'skillamigo.official@gmail.com'
    )
    ON CONFLICT (user_id) DO NOTHING;
  `);
};

// The account may already hold coins and ledger rows, so it is kept.
exports.down = () => {};
