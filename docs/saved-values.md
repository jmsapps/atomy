# Saved values

Atomy keeps the usernames, passwords and PINs you save on this computer. It needs
no account, plug-in or network.

## Where they are kept

| What | Where |
|---|---|
| Each value, encrypted with AES-256-GCM | `~/.atomy/vault`, one file per value |
| The key that decrypts them, on a Mac | Your login keychain, as **Atomy vault** |
| The key that decrypts them, on Windows and Linux | `~/.atomy/vault.key` |
| Names, fields and which environments use them | The project library |

Cases, project bundles, downloaded results and library copies hold only a reference, so a
teammate saves their own values the first time they run a case.

`~` is your user folder, such as `C:\Users\you` on Windows.

A run uses the values you approved without asking, including after a restart. On a Mac, Atomy
asks macOS for Touch ID or your Mac password before it shows or changes one.

On Windows and Linux the key is a file beside the vault, so anyone who can read your
user folder can decrypt the values. Atomy lets you change a saved value there but never
shows it. Use test accounts only.

On a Mac, the keychain protects the key from other accounts and from someone who has only
your files. It does not protect it from another program running as you while your
Mac is unlocked, so use test accounts here.

## Save one while recording

Ctrl+click the field and choose **Create saved value**, or type into the page and
accept the offer to save your sign-in. Both happen in the side panel. A green message
confirms each value once it is in the vault, and the timeline shows
**From your vault** under the action that uses it.

## Manage them

Open a project in the Atomy window, choose **Project ▸ Saved values**, then **Manage**.

- On a Mac, **Show** and **Change** need authentication. macOS names `osascript` in its
  window, which is the built-in tool Atomy uses to ask. A shown value hides again
  after 30 seconds, and leaving the page locks it.
- **Rename** changes only the name you see. Every step still works.
- **Change** applies from the next run. A run in progress keeps the old value.
- **Disconnect** stops using the value in the selected environment. The value and the other
  environments stay as they are.
- **Remove** deletes the value everywhere. It stops any run using it, reports that run as Blocked and closes
  a recording browser it was filled into. Your steps stay and ask for a value again.

A block keeps the saved values it was recorded with, so inserting it asks nothing. If
one is missing, Atomy asks for the new value before inserting or running. Saving it
there fixes every test that uses it.

## In more than one environment

Each environment has its own connections to the same vault. The first time a case runs in
SIT, Atomy asks which value to use there. Choose one you already have or create another.
Atomy never picks one for you, even when both environments share a sign-in site.

Renaming an environment or changing its base URL keeps its connections. A value for a
separate sign-in site is filled only at that site.

## If they can't be used

| Atomy says | Do this |
|---|---|
| **Your keychain is locked** | Choose **Unlock** and enter your Mac password. |
| **Saved values can't be reached**, on a Mac | Open Keychain Access, check that the login keychain is listed, then choose **Check again**. |
| **Saved values can't be reached**, on Windows or Linux | Atomy names the key file it can't use. Fix or restore it, then choose **Check again**. |
| **Needs a value** | The value or its key is gone. Choose **Manage** and enter it again. |

To erase everything, remove the values in Atomy, then delete `~/.atomy/vault` and
the **Atomy vault** item in Keychain Access. On Windows and Linux, delete
`~/.atomy/vault.key` instead of the Keychain Access item.

`--vault <folder>`, `--keychain <file>` and `--key-file <file>` start Atomy with a separate vault, for
example to try it without touching your own.
