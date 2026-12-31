// Account dialog: guest name, sign up, log in, log out.

import { h, fill, openDialog, busy, toast } from '../ui/dom.js';
import { getMe, isUser, login, logout, rename, signup } from '../ui/session.js';
import { navigate, reload } from '../ui/router.js';

export function openAccount(mode = 'signup') {
  const body = h('div', { class: 'stack' });
  const dlg = openDialog({ title: isUser() ? 'Your account' : 'Playing as a guest', content: body });
  // Your seat belongs to who you were when you sat down, so switching mid-game would lose it.
  const inGame = document.body.dataset.playing === 'yes';
  if (isUser()) renderUser();
  else renderGuest(mode);

  function renderUser() {
    fill(body,
      h('p', null, 'You are logged in as ', h('strong', null, getMe().name), '. Finished games and settings are saved to your account.'),
      inGame && h('p', { class: 'muted' }, 'You can log out once your game is over.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-primary', onClick: () => { dlg.close(); navigate('/history'); } }, 'Your games'),
        h('button', {
          class: 'btn', disabled: inGame,
          onClick: (e) => busy(e.currentTarget, async () => {
            try {
              await logout();
              dlg.close();
              toast('Logged out');
              reload();
            } catch (err) { toast(err.message, { error: true }); }
          }),
        }, 'Log out')));
  }

  function renderGuest(which) {
    const isSignup = which === 'signup';
    const error = h('p', { class: 'form-error', role: 'alert' });
    const submit = h('button', { class: 'btn btn-primary btn-block', disabled: inGame }, isSignup ? 'Create account' : 'Log in');
    const username = h('input', { type: 'text', id: 'acc-user', name: 'username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true, maxlength: 20 });
    const password = h('input', { type: 'password', id: 'acc-pass', name: 'password', autocomplete: isSignup ? 'new-password' : 'current-password', required: true });
    const pick = (value, text) => h('label', { class: 'choice' },
      h('input', { type: 'radio', name: 'acc-mode', value, checked: which === value, onChange: () => { renderGuest(value); body.querySelector(`input[value=${value}]`).focus(); } }),
      h('span', null, text));
    fill(body,
      nameForm({ onSaved: () => toast('Name changed') }),
      h('p', { class: 'muted' }, 'An account is optional. It keeps your finished games and settings, and works on all your devices.'),
      h('fieldset', { class: 'choices' }, h('legend', { class: 'sr-only' }, 'Sign up or log in'), pick('signup', 'Sign up'), pick('login', 'Log in')),
      h('form', {
        class: 'stack',
        onSubmit: (e) => {
          e.preventDefault();
          error.textContent = '';
          busy(submit, async () => {
            try {
              await (isSignup ? signup : login)(username.value.trim(), password.value);
              dlg.close();
              toast(isSignup ? `Welcome, ${getMe().name}` : `Welcome back, ${getMe().name}`);
              reload();
            } catch (err) { error.textContent = err.message; }
          });
        },
      },
      h('div', { class: 'field' }, h('label', { for: 'acc-user' }, 'Username'), username),
      h('div', { class: 'field' }, h('label', { for: 'acc-pass' }, 'Password'), password),
      isSignup && h('p', { class: 'muted small' }, "We don't ask for an email address, so a forgotten password can't be reset. Keep it somewhere safe."),
      error,
      inGame && h('p', { class: 'muted' }, 'You can sign up or log in once your game is over.'),
      submit));
  }
}

/** The guest's display name with a save button. */
export function nameForm({ onSaved }) {
  const input = h('input', { type: 'text', id: 'guest-name', maxlength: 20, required: true, value: getMe().name, autocomplete: 'nickname' });
  const error = h('p', { class: 'form-error', role: 'alert' });
  const button = h('button', { class: 'btn' }, 'Save');
  return h('form', {
    class: 'field',
    onSubmit: (e) => {
      e.preventDefault();
      error.textContent = '';
      busy(button, async () => {
        try { await rename(input.value.trim()); onSaved(); } catch (err) { error.textContent = err.message; }
      });
    },
  },
  h('label', { for: 'guest-name' }, 'Name other players see'),
  h('div', { class: 'row', dataset: { nowrap: '' } }, input, button),
  error);
}
