# Glossary

The domain language of the Slash template and the products made from it: one word per idea, so docs and
code say the same thing. Each term is defined once. A new or changed term goes here.

## Slash template

**Domain**:
A business capability with its own rules and, where needed, its own API and pages.

**Engine**:
The TypeScript library that implements a domain's rules.

**Part**:
A removable slice of the template, such as the web app and its domain interfaces.

**Template marker**:
A begin and end comment pair, named for one part, around the lines that belong to that part. init keeps
or removes those lines with the part, and the markers with them.

## Request capture

**Capture** records one authenticated attempt to deliver a request in a non-live workspace.

**Provider** interprets a signed operation and returns a simulated response and, on acceptance, a normalized message.

**Fault** asks the fake to refuse a delivery or lose its reply once.

**Revealer** is a role allowed to read individual URLs removed from a captured message.
