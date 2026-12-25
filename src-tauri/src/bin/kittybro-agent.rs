fn main() {
    if let Err(error) = kittybro_lib::gateway::cli_main() {
        eprintln!("kittybro-agent: {error}");
        std::process::exit(1);
    }
}
