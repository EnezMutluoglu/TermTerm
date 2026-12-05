#[cfg(all(feature = "vpn-candidate", feature = "e2e"))]
compile_error!("The production VPN candidate cannot include the development test driver");
pub mod archive;
pub mod authenticator;
pub mod commands;
pub mod connections;
pub mod crypto;
pub mod files;
#[cfg(test)]
mod import_compatibility_tests;
pub mod imports;
#[cfg(test)]
mod integration_tests;
pub mod integrations;
pub mod keys;
pub mod metrics;
pub mod model;
pub mod operations;
pub mod passwords;
pub mod platform;
pub mod remember;
pub mod shared_terminal;
pub mod ssh_compat;
pub mod state;
pub mod team;
pub mod team_v2;
pub mod sync;
pub mod transfers;
pub mod tunnels;
pub mod updater;
pub mod vault;
pub mod vpn;
mod vpn_lifecycle;
mod vpn_sso;
#[cfg(all(target_os = "linux", feature = "vpn-webkit-fixture"))]
pub use vpn_sso::native_webkit_response_fixture;
#[cfg(windows)]
mod vpn_bundle;
pub fn run() {
    use commands::*;
    use tauri::Manager;
    let shutting_down = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let builder = tauri::Builder::default();
    #[cfg(all(feature = "e2e", debug_assertions))]
    let builder = builder
        .plugin(tauri_plugin_wdio::init())
        .plugin(tauri_plugin_wdio_webdriver::init());
    builder
        .manage(std::sync::Arc::new(state::AppState::default()))
        .manage(updater::UpdateState::default())
        .manage(termterm_team_client::desktop::DesktopState::default())
        .manage(team_v2::NativeConnections::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(|invoke: tauri::ipc::Invoke<tauri::Wry>| {
            // Remote auth pages must remain unprivileged even if they reach a local document.
            if vpn_sso::is_auth_view(invoke.message.webview_ref().label()) {
                invoke.resolver.reject("VPN authentication views cannot use application IPC");
                return true;
            }
            let handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
            vpn::vpn_status,
            vpn::vpn_profiles,
            vpn::vpn_import,
            vpn::vpn_profile_save,
            vpn::vpn_profile_delete,
            vpn::vpn_sessions,
            vpn::vpn_connect,
            vpn::vpn_disconnect,
            vpn::vpn_answer,
            vpn_sso::vpn_sso_open,
            vpn_sso::vpn_sso_close,
            vpn_sso::vpn_sso_test_start,
            vpn_sso::vpn_sso_test_isolation,
            vpn_sso::vpn_sso_test_diagnostics,
            team_v2::team_v2_login,
            team_v2::signin::team_v2_saved_login,
            team_v2::signin::team_v2_login_remembered,
            team_v2::signin::team_v2_forget_login,
            team_v2::team_v2_compatibility,
            team_v2::team_v2_submit_drafts,
            team_v2::team_v2_action,
            team_v2::team_v2_logout,
            team_v2::terminal::team_v2_start,
            team_v2::terminal::team_v2_document_start,
            team_v2::sftp::team_v2_sftp,
            team_v2::tunnel::team_v2_tunnel,
            passwords::password_board,
            authenticator::authenticator,
            team::migration::team_migration_export,
            team::migration::team_migration_preview,
            team::team_auth,
            team::team_offline,
            team::team_status,
            team::team_request,
            team::team_open_vault,
            team::team_save,
            team::team_history,
            team::team_checkout,
            team::team_decide,
            team::team_move,
            team::team_logout,
            updater::update_info,
            updater::update_check,
            updater::update_install,
            app_info,
            vault_create,
            vault_open,
            vault_open_remembered,
            vault_try_open_remembered,
            vault_remember_status,
            vault_remember,
            vault_info,
            vault_lock,
            records_save,
            records_delete,
            vault_copy,
            backup_create,
            backup_bundle,
            csv_headers,
            backup_preview,
            backup_restore,
            import_preview,
            import_apply,
            operation_cancel,
            transfer_control,
            export_preview,
            export_write,
            key_import,
            key_generate,
            agent_identities,
            key_install,
            sync_status,
            sync_preview,
            sync_bind,
            session_start,
            session_input,
            session_metrics_set,
            prompt_answer,
            sftp_connect,
            sftp_disconnect,
            file_list,
            file_local_location,
            file_action,
            file_edit,
            file_edit_save,
            file_transfer,
            tunnel_start,
            tunnel_stop,
            sync_test,
            sync_watch,
            sync_prepare,
            sync_list,
            sync_upload,
            sync_run,
            sync_resolve,
            sync_download,
            team_list,
            team_set,
            share_list,
            share_start,
            share_control,
            serial_ports,
            lab_profile,
            cloud_discover,
            api_bridge
        ];
            handler(invoke)
        })
        .build(tauri::generate_context!())
        .expect("TermTerm startup failed")
        .run(move |app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if !shutting_down.swap(true, std::sync::atomic::Ordering::SeqCst) {
                    api.prevent_exit();
                    let app = app.clone();
                    let state = app.state::<state::Shared>().inner().clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = app.state::<termterm_team_client::desktop::DesktopState>().logout();
                        let _ = tokio::time::timeout(
                            std::time::Duration::from_secs(8),
                            commands::close_connections(&state),
                        )
                        .await;
                        app.exit(0);
                    });
                }
            }
        });
}
