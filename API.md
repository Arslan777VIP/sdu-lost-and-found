# Backend API for the frontend

Run `npm ci` and `npm start` from the repository root. The development server listens at `http://127.0.0.1:3000`. The API uses the existing session cookie. Send JSON for POST, PATCH and DELETE requests. Use `{}` for DELETE. Requests from the same origin send the cookie automatically.

## Item photos

Create or update the listing using the existing JSON endpoints. Upload the optional photo separately:

| Method and path | Behavior |
| --- | --- |
| `PUT /api/items/:id/photo` | Upload or replace the photo. Send the File as the raw request body, with `Content-Type: image/jpeg`, `image/png` or `image/webp`. |
| `GET /api/photos/:filename` | Public image URL. Use it as an image source. |
| `DELETE /api/items/:id/photo` | Remove the photo. Returns `{"photo_url":null}`. |

```js
const response = await fetch('/api/items/' + itemId + '/photo', {
  method: 'PUT',
  headers: { 'Content-Type': file.type },
  body: file
});
const result = await response.json();
```

The server checks the actual format, decodes and re-encodes the image. The upload and resulting image are limited to 5 MiB. Photos are limited to 25 million pixels and one frame. Only the author can change a photo while the listing is open and awaiting claims. SQLite stores the generated filename and image data in the local ignored database.

```json
{"photo_url":"/api/photos/6aeb2c3c-3fd5-4cdc-a415-fdbd4f459986.webp"}
```

`GET /api/items` and the profile listing array include `photo_url` on every listing. Use the existing placeholder when the value is null. An image upload error leaves the listing and its previous photo available.

## Personal profile

`GET /api/profile` returns the signed-in profile, their listings, and the same incoming and outgoing claims as `GET /api/claims`. Listing and claim objects have the same shape as on the existing endpoints.

```json
{"user":{"id":12,"name":"Aruzhan","email":"aruzhan@example.test"},"items":[],"claims":[],"avatar_url":null}
```

`PATCH /api/profile` takes `{"name":"Aruzhan S."}` and returns the updated profile. Names must have 2–60 characters. The email is returned only to the signed-in account.

```json
{"user":{"id":12,"name":"Aruzhan S.","email":"aruzhan@example.test"}}
```

### Optional avatar

`PUT /api/profile/avatar` uploads or replaces the current user's avatar. Send the raw image with the same types and limits as an item photo. The response is `{"avatar_url":"/api/profile/avatar/6aeb2c3c-3fd5-4cdc-a415-fdbd4f459986.png"}`. Use that URL for the current user's profile image. The GET request for this URL requires the owner's session.

`DELETE /api/profile/avatar` accepts `{}` and returns `{"avatar_url":null}`.

## Messages

Open the conversation for an accepted claim using the **claim ID**. Only the listing author and approved claimant can read or write messages. Render message text as text content.

`GET /api/claims/7/messages?after=0` returns up to 100 messages in ascending order. Poll every five seconds with the last `next_after` value and append unseen IDs. If `has_more` is true, fetch the next page immediately. Stop polling when the conversation closes in the UI or becomes read-only.

```json
{
  "messages":[{"id":31,"sender_id":12,"text":"See you by the library.","created_at":"2026-12-11T09:30:00.000Z"}],
  "next_after":31,
  "has_more":false,
  "read_only":false
}
```

`POST /api/claims/7/messages` accepts `{"text":"See you by the library."}` and returns HTTP 201:

```json
{"message":{"id":31,"sender_id":12,"text":"See you by the library.","created_at":"2026-12-11T09:30:00.000Z"}}
```

After `PATCH /api/claims/7/received`, history remains readable, `read_only` becomes true and new messages receive HTTP 409. Disable the send form when you receive either signal.

Errors use `{"error":"…"}`. Common statuses are 400 for invalid input, 401 for a missing session, 403 for restricted access, 404 for a missing resource, 409 for a closed workflow, 413 for an oversized image and 415 for an unsupported media type.
