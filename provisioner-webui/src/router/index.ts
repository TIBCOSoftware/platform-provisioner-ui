/*
 * Copyright © 2025. Cloud Software Group, Inc.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { createRouter, createWebHistory } from "vue-router";
import utils from "../utils";
import DocsView from "@/views/DocsView.vue";
import ErrorView from "@/views/ErrorView.vue";
import LoginView from "@/views/LoginView.vue";
import PipelineView from "@/views/PipelineView.vue";
import TaskStatusView from "@/views/TaskStatusView.vue";
import WelcomeView from "@/views/WelcomeView.vue";

const index = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: "/",
      name: "Welcome",
      component: WelcomeView,
      meta: {
        requiresAuth: true
      }
    },
    {
      path: "/login",
      name: "Login",
      // route level code-splitting
      // this generates a separate chunk (About.[hash].js) for this route
      // which is lazy-loaded when the route is visited.
      component: LoginView
    },
    {
      path: "/error",
      name: "Error",
      component: ErrorView
    },
    {
      path: "/docs/:name",
      name: "Docs",
      component: DocsView,
      meta: {
        requiresAuth: true
      }
    },
    {
      path: "/:catchAll(.*)",
      redirect: "/"
    },
    {
      path: "/status",
      name: "Status",
      component: TaskStatusView,
      meta: {
        requiresAuth: true
      },
      props: (route) => ({ account: route.query.account, action: route.query.action })
    },
    {
      path: "/pipelines/:name?",
      name: "Pipelines",
      component: PipelineView,
      meta: {
        requiresAuth: true
      }
    }
  ]
});

index.beforeEach((to, from, next) => {
  if (to.matched.some((record) => record.meta.requiresAuth)) {
    // this route requires auth, check if logged in
    // if not login, redirect to login page.
    utils
      .loggedIn()
      .then(() => {
        // The account is resolved server-side from the authenticated session
        // user; do not pass a client-supplied email (see TPSEC-107).
        return utils
          .httpGet("/cic2-ws/v1/getAccountBySsoUser")
          .then((account) => {
            if (account?.length > 0) {
              next();
            } else {
              next("/error?code=403");
            }
          })
          .catch(() => {
            next("/error?code=403");
          });
      })
      .catch(() => {
        // Note: when the current page is root page or error page, callbackUrl should be empty.
        // Use a same-origin ROOT-RELATIVE path (not the absolute href) so it passes
        // getSafeCallbackUrl's open-redirect allowlist and the deep link is preserved
        // after login (TPSEC-117 follow-up: an absolute URL would be rejected -> "/").
        const relativeTarget = window.location.pathname + window.location.search + window.location.hash;
        const callbackUrl = ["/", "/error"].includes(window.location.pathname) ? "" : encodeURIComponent(relativeTarget);
        next("/login" + (callbackUrl ? "?callbackUrl=" + callbackUrl : ""));
      });
  } else {
    next(); // does not require auth, make sure to always call next()!
  }
});

export default index;
