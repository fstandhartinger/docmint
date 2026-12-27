'use strict';

const nodemailer = require('nodemailer');

function sesRecoveryTransport() {
  const user = process.env.MINT_RECOVERY_SES_SMTP_USER;
  const pass = process.env.MINT_RECOVERY_SES_SMTP_PASSWORD;
  if (!user || !pass) throw new Error('SES recovery SMTP credentials are missing');
  return nodemailer.createTransport({
    host: 'email-smtp.eu-central-1.amazonaws.com',
    port: 587,
    secure: false,
    requireTLS: true,
    auth: { user, pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
}

module.exports = { sesRecoveryTransport };
