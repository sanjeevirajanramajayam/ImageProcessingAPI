import { privateAxios } from "../api/axios";
import { authContext } from "../context/AuthContext";
import { useContext, useEffect, useRef } from "react";
import useRefreshToken from "./useRefreshToken";
import loadContext from "../context/LoadingContext";

const useAxiosPrivate = () => {
  const { auth, setAuth } = useContext(authContext);
  const { loading, setLoading } = useContext(loadContext)
  const refresh = useRefreshToken();

  useEffect(() => {
    console.log(auth);
  }, [auth]);

  useEffect(() => {
    const reqInterceptors = privateAxios.interceptors.request.use(
      (config) => {
        if (!config.headers["Authorization"] && auth?.accessToken) {
          config.headers["Authorization"] = `Bearer ${auth.accessToken}`;
        }
        setLoading(true);
        return config;
      },
      (error) => {
        setLoading(false);
        return Promise.reject(error);
      },
    );

    const resInterceptors = privateAxios.interceptors.response.use(
      (response) => {
        setLoading(false);
        return response;
      },
      async (error) => {
        const prevRequest = error?.config;
        const status = error?.response?.status;

        // [WHY]: verifyJWT returns 401 when the Authorization header is missing/invalid and 403
        //        when the token is expired. Also, any terminal error must reset `loading` to false
        //        so the UI is never permanently stuck in a loading state.
        // [HOW]: Retry once on 401/403 after refreshing the access token; always clear `loading`
        //        if refresh fails or on any non-retryable error.
        // [INVARIANTS/WHEN]: `prevRequest.sent` guarantees at most one refresh retry per request.
        if ((status === 401 || status === 403) && prevRequest && !prevRequest.sent) {
          prevRequest.sent = true;
          try {
            const accessToken = await refresh();
            prevRequest.headers["Authorization"] = `Bearer ${accessToken}`;
            return privateAxios(prevRequest);
          } catch (refreshError) {
            setLoading(false);
            return Promise.reject(refreshError);
          }
        }

        setLoading(false);
        return Promise.reject(error);
      },
    );

    return () => {
      privateAxios.interceptors.response.eject(resInterceptors);
      privateAxios.interceptors.request.eject(reqInterceptors);
    };
  }, [auth, refresh]);

  return privateAxios;
};

export default useAxiosPrivate;
