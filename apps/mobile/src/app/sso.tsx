import { Redirect } from "expo-router";

// The return link from Microsoft / Google (northgate://sso?...) opens the app at this route. The sign-in screen reads the link itself,
// so this only sends the person on, instead of showing "unmatched route".
export default function SsoReturn() {
  return <Redirect href="/" />;
}
